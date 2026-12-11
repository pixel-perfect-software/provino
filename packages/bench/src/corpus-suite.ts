// The kill-check's corpus suites (Track 12 R6's five repositories): each R6 subject of the corpus
// manifest timed under R5's protocol against its own installed Jest, from its frozen install, with
// its own config and argv. The harness owns everything that touches the repository (the manifest,
// the install record, the sandbox probe, the packed candidate, the R6 read and the held tree); this
// file plans the timed runs over what it hands back and lists the caches a cold run deletes.
import { join, relative } from 'node:path'
import type { ParityReport } from '@provino/harness'
import type {
  CandidateInstall,
  CandidateParity,
  CorpusRepo,
  CorpusSubject,
  HeldCommand,
  HeldTree,
  JestProjectDirs,
} from '@provino/harness/corpus'
import type { BenchResult, BenchSubject } from '@provino/types'
import { BenchError } from './errors.ts'
import type { ExecProcess } from './exec.ts'
import { DRY_RUN_RUNNER } from './kill-check.ts'
import { type StatusParity, unavailableParity } from './parity.ts'
import { type BenchSubjectSpec, type CacheDir, type RunEvent, runBench } from './run-bench.ts'

/**
 * What the kill-check needs from the corpus, so a test can replace all of it: nothing here runs
 * third-party code but through the harness's isolation.
 * @public
 */
export interface CorpusHost {
  /** The repository a suite names and its one subject marked `r6` in the manifest. */
  subject(name: string): Promise<{ readonly repo: CorpusRepo; readonly subject: CorpusSubject }>
  /** Whether the repository is installed at its pin. */
  installed(repo: CorpusRepo): Promise<boolean>
  /** The sandbox probe: its lines when the sandbox holds; it throws when it does not. */
  probe(): Promise<readonly string[]>
  /** Packs this checkout's build and installs it (or reuses the install of the same tarballs). */
  prepareCandidate(): Promise<CandidateInstall>
  /** The R6 read of the subject against reference run 1 (the candidate is run when it must be). */
  readCandidate(
    repo: CorpusRepo,
    subject: CorpusSubject,
    candidate: CandidateInstall,
  ): Promise<CandidateParity & { readonly ran: boolean }>
  /** Clones and prepares the subject's tree once and holds it for the timed runs. */
  hold(
    repo: CorpusRepo,
    subject: CorpusSubject,
    candidate: CandidateInstall | undefined,
  ): Promise<HeldTree>
}

/**
 * The real corpus: the manifest, the work directory and the harness's runs. The harness's corpus
 * entry is imported on first use, so a command that runs no corpus suite never loads it.
 * @public
 */
export function defaultCorpusHost(env: NodeJS.ProcessEnv = process.env): CorpusHost {
  const harness = once(() => import('@provino/harness/corpus'))
  const manifest = once(async () => {
    const corpus = await harness()
    return corpus.readCorpusManifest(corpus.defaultManifestPath())
  })
  const root = once(async () => (await harness()).corpusWorkRoot(env))
  return {
    subject: async (name) => {
      const { repos } = await manifest()
      const repo = repos.find((entry) => entry.id === name)
      const subject = repo?.subjects.find((entry) => entry.r6)
      if (repo === undefined || subject === undefined) {
        throw new BenchError(
          'BENCH_INVALID_SPEC',
          `the corpus manifest has no repository ${name} with a subject marked r6`,
        )
      }
      return { repo, subject }
    },
    installed: async (repo) =>
      (await (await harness()).readInstallRecord(repo, await root())) !== undefined,
    probe: async () => (await (await harness()).runProbe({ workRoot: await root() })).lines,
    prepareCandidate: async () => {
      const corpus = await harness()
      return corpus.prepareCandidate({ workRoot: await root(), deps: corpus.defaultDeps })
    },
    readCandidate: async (repo, subject, candidate) =>
      (await harness()).readCandidate(repo, subject, {
        workRoot: await root(),
        candidate: { from: candidate.dir, key: candidate.key },
        today: new Date().toISOString().slice(0, 10),
      }),
    hold: async (repo, subject, candidate) =>
      (await harness()).holdSubjectTree(repo, subject, {
        workRoot: await root(),
        ...(candidate === undefined
          ? {}
          : { candidate: { from: candidate.dir, key: candidate.key } }),
      }),
  }
}

/** Runs `make` once; every later call gets the same promise, a rejection included. */
export function once<T>(make: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined
  return () => {
    pending ??= make()
    return pending
  }
}

/**
 * The caches each runner reads in a held tree, which a cold run of that runner deletes, from each
 * project Jest resolves (`--showConfig`):
 *
 * - Jest: each project's `cacheDirectory` (the config's, else Jest's default under the tree's
 *   `TMPDIR`, which the held tree keeps for all its runs). Its haste map and transform cache live there.
 * - Provino (`provino jest`): each project's results and transform caches, which are
 *   `<rootDir>/node_modules/.cache/provino` when the config names no `cacheDirectory` and
 *   `<cacheDirectory>/provino` when it does (both are listed, since a resolved config doesn't say
 *   which it was, and deleting one that was never made costs nothing), and the bin's Node compile
 *   cache, `<cwd>/node_modules/.cache/provino/compile`, inside the listed `<cwd>` one.
 *
 * The two lists share no directory, so a cold run of one runner never empties the other's warm
 * cache, and neither runner reads the other's. A directory listed twice is listed once.
 * @public
 */
export function corpusCaches(
  projects: readonly JestProjectDirs[],
  cwd: string,
): { readonly jest: readonly CacheDir[]; readonly provino: readonly CacheDir[] } {
  const unique = (paths: readonly string[], kind: CacheDir['kind']): CacheDir[] =>
    [...new Set(paths)].map((path) => ({ kind, path }))
  return {
    jest: unique(
      projects.map((project) => project.cacheDirectory),
      'jest',
    ),
    provino: unique(
      [
        join(cwd, 'node_modules', '.cache', 'provino'),
        ...projects.flatMap((project) => [
          join(project.rootDir, 'node_modules', '.cache', 'provino'),
          join(project.cacheDirectory, 'provino'),
        ]),
      ],
      'provino',
    ),
  }
}

/**
 * The record's command for a held runner: its working directory relative to the repository root
 * and Node with the bin and arguments, without the sandbox's wrap (whose profile is a few kilobytes
 * of text and names this machine's paths).
 */
function commandLine(command: HeldCommand, cwd: string, repoRoot: string): string {
  return `(cd ${relative(repoRoot, cwd) || '.'} && node ${relative(cwd, command.bin)}${command.args.length === 0 ? '' : ` ${command.args.join(' ')}`})`
}

/**
 * The timed subjects of a corpus suite in a held tree: the subject's own Jest as the baseline, then
 * `provino jest` at the tier it runs a project at (`realm`, no flag), each with its own caches and
 * the tree's whole environment; on a dry run Jest again in Provino's place, under `DRY_RUN_RUNNER`.
 * No `-w` is added: each runner keeps its default workers unless the subject's own argv sets them.
 * @public
 */
export function planCorpusSuite(
  held: HeldTree,
  projects: readonly JestProjectDirs[],
  options: {
    readonly configPath: string | undefined
    readonly dryRun: boolean
    readonly repoRoot: string
  },
): readonly BenchSubjectSpec[] {
  const caches = corpusCaches(projects, held.cwd)
  const spec = (
    command: HeldCommand,
    subject: Pick<BenchSubject, 'runner' | 'isolation'>,
    cacheDirs: readonly CacheDir[],
  ): BenchSubjectSpec => ({
    subject: {
      ...subject,
      version: command.version,
      command: commandLine(command, held.cwd, options.repoRoot),
      ...(options.configPath === undefined ? {} : { configPath: options.configPath }),
    },
    argv: command.argv,
    cwd: held.cwd,
    env: held.env,
    envOnly: true,
    caches: cacheDirs,
  })
  const jest = spec(held.jest, { runner: 'jest', isolation: 'runner-default' }, caches.jest)
  if (options.dryRun) {
    return [
      jest,
      { ...jest, subject: { ...jest.subject, runner: DRY_RUN_RUNNER, isolation: 'realm' } },
    ]
  }
  if (held.provino === undefined) {
    throw new BenchError(
      'BENCH_INVALID_SPEC',
      `${held.subject}: the held tree has no provino command, so there is no candidate to time`,
    )
  }
  return [jest, spec(held.provino, { runner: 'provino:jest', isolation: 'realm' }, caches.provino)]
}

/**
 * The R6 read's report as the gate's status parity. The share is the read's own, status parity
 * over the compared tests: the subject's committed exclusions and flaky list leave tests out of the
 * comparison exactly as the R6 read leaves them out, and nothing else does. A read that compared
 * nothing fails the gate (no reference test to compare).
 * @public
 */
export function corpusStatusParity(report: ParityReport): StatusParity {
  const { counts } = report
  const failing = report.diffs.filter((diff) => diff.kind !== 'passing-assertions')
  return {
    candidate: 'provino',
    ok: counts.statusMatched === counts.comparedTests && counts.comparedTests > 0,
    referenceTests: counts.comparedTests,
    statusMatched: counts.statusMatched,
    candidateOnlyTests: counts.candidateOnlyTests,
    files: counts.files,
    filesMatched: counts.filesMatched,
    failing,
    assertionDiffs: report.diffs.filter((diff) => diff.kind === 'passing-assertions'),
  }
}

/**
 * What the corpus suites of one kill-check share: the host, and the probe and candidate install,
 * each made once for the whole command (a failure is kept, so every suite that needs it fails with
 * the same reason and nothing is tried twice).
 * @public
 */
export interface CorpusRun {
  readonly host: CorpusHost
  readonly probe: () => Promise<readonly string[]>
  readonly candidate: () => Promise<CandidateInstall>
}

/**
 * One kill-check's shared corpus state over `host`.
 * @public
 */
export function corpusRun(host: CorpusHost): CorpusRun {
  return { host, probe: once(() => host.probe()), candidate: once(() => host.prepareCandidate()) }
}

/**
 * Measures one corpus suite: the subject (it must be installed), the sandbox probe (once per
 * command), the packed candidate (once per command) and the R6 read, then one held tree for every
 * timed run (`--showConfig` first, untimed, for the cache list), released afterwards whatever
 * happened. On a dry run there is no candidate and no read. The read is handed to `onParity` as
 * soon as it exists, so a suite whose runs then fail keeps it; a read that throws is an unavailable
 * parity, which fails the gate closed, and the runs still happen. Anything else that fails throws,
 * and the caller reports the suite as failed.
 * @public
 */
export async function measureCorpusSuite(
  name: string,
  context: {
    readonly run: CorpusRun
    readonly dryRun: boolean
    readonly repoRoot: string
    readonly timeoutMs: number
    readonly exec?: ExecProcess
    readonly onRun: (event: RunEvent) => void
    readonly onParity: (parity: StatusParity) => void
    readonly log: (line: string) => void
  },
): Promise<{
  readonly results: readonly BenchResult[]
  /** The versions run, for the record's `machine.runners`. */
  readonly runners: Readonly<Record<string, string>>
}> {
  const { run, dryRun, log } = context
  const { repo, subject } = await run.host.subject(name)
  if (!(await run.host.installed(repo))) {
    throw new BenchError(
      'BENCH_INVALID_SPEC',
      `${repo.id} is not installed at ${repo.sha.slice(0, 12)} in the corpus work directory ($PROVINO_CORPUS_DIR, else .refs/corpus): run "pnpm provino-harness corpus fetch ${repo.id}" and "corpus install ${repo.id}" first`,
    )
  }
  for (const line of await run.probe()) log(`probe: ${line}`)
  let candidate: CandidateInstall | undefined
  const runners: Record<string, string> = {}
  if (!dryRun) {
    candidate = await run.candidate()
    runners['provino-packed'] = candidate.version
    runners['provino-packed-key'] = candidate.key
    let parity: StatusParity
    try {
      const read = await run.host.readCandidate(repo, subject, candidate)
      log(
        `R6 read (${read.ran ? 'ran the candidate' : 'kept the candidate run of this build'}): ${read.line}`,
      )
      for (const warning of read.warnings) log(warning)
      parity = corpusStatusParity(read.report)
    } catch (error) {
      if (!(error instanceof Error)) throw error
      const code = Reflect.get(error, 'code')
      parity = unavailableParity(
        typeof code === 'string' ? `${code}: ${error.message}` : error.message,
      )
    }
    context.onParity(parity)
  }
  const held = await run.host.hold(repo, subject, candidate)
  try {
    log(
      `holding ${subject.id}'s tree at ${held.tree} for every timed run (clone ${held.cloneMs} ms, prepare ${held.prepareMs} ms, local, not timed)`,
    )
    const projects = await held.jestProjects()
    const subjects = planCorpusSuite(held, projects, {
      configPath: subject.config[0],
      dryRun,
      repoRoot: context.repoRoot,
    })
    runners[`jest@${name}`] = held.jest.version
    // R6 fixes 10 warm and 5 cold runs, so the defaults are used and no count is passed.
    const results = await runBench({
      benchId: name,
      subjects,
      timeoutMs: context.timeoutMs,
      ...(context.exec === undefined ? {} : { exec: context.exec }),
      onRun: context.onRun,
    })
    return { results, runners }
  } finally {
    await held.release()
  }
}
