// The kill-check's corpus suites (Track 12 R6's five repositories): each R6 subject of the corpus
// manifest timed under R5's protocol against its own installed Jest, from its frozen install, with
// its own config and argv. The harness owns everything that touches the repository (the manifest,
// the install record, the sandbox probe, the packed candidate, the R6 read and the held tree); this
// file plans the timed runs over what it hands back and lists the caches a cold run deletes.
import { basename } from 'node:path'
import { type ParityReport, R2_MAX_EXCLUDED_SHARE } from '@provino/harness'
import type {
  CandidateInstall,
  CandidateParity,
  CorpusRepo,
  CorpusSubject,
  HeldCommand,
  HeldTree,
  JestProjectDirs,
} from '@provino/harness/corpus'
import { defaultCacheDir } from '@provino/orchestrator'
import type { BenchResult, BenchSubject } from '@provino/types'
import { BenchError } from './errors.ts'
import type { ExecProcess } from './exec.ts'
import { dryRunStandIn } from './kill-check.ts'
import {
  overExcludedCap,
  parityOrUnavailable,
  type StatusParity,
  splitParityDiffs,
} from './parity.ts'
import { type BenchSubjectSpec, type CacheDir, type RunEvent, runBench } from './run-bench.ts'

/**
 * What the kill-check needs from the corpus, so a test can replace all of it: nothing here runs
 * third-party code but through the harness's isolation.
 * @public
 */
export interface CorpusHost {
  /** The repository a suite names and its one subject marked `r6` in the manifest. */
  subject(name: string): Promise<{ readonly repo: CorpusRepo; readonly subject: CorpusSubject }>
  /** Throws, saying what to run, unless the repository is installed at its pin. */
  requireInstalled(repo: CorpusRepo): Promise<void>
  /** The sandbox probe: its lines when the sandbox holds; it throws when it does not. */
  probe(): Promise<readonly string[]>
  /** Packs this checkout's build and installs it (or reuses the install of the same tarballs). */
  prepareCandidate(): Promise<CandidateInstall>
  /** The R6 read of the subject against reference run 1 (the candidate is run when it must be). */
  readCandidate(
    repo: CorpusRepo,
    subject: CorpusSubject,
    candidate: CandidateInstall,
  ): Promise<CandidateParity & { readonly ran: boolean; readonly exitCode: number | null }>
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
      const found = (await harness()).r6Subject(await manifest(), name)
      if (found === undefined) {
        throw new BenchError(
          'BENCH_INVALID_SPEC',
          `the corpus manifest has no repository ${name} with a subject marked r6`,
        )
      }
      return found
    },
    requireInstalled: async (repo) => {
      const corpus = await harness()
      if ((await corpus.readInstallRecord(repo, await root())) === undefined) {
        throw new BenchError('BENCH_INVALID_SPEC', corpus.notInstalledMessage(repo))
      }
    },
    probe: async () => (await (await harness()).runProbe({ workRoot: await root() })).lines,
    prepareCandidate: async () => {
      const corpus = await harness()
      return corpus.prepareCandidate({ workRoot: await root(), deps: corpus.defaultDeps })
    },
    readCandidate: async (repo, subject, candidate) => {
      const corpus = await harness()
      return corpus.readCandidate(repo, subject, {
        workRoot: await root(),
        candidate: corpus.candidateRef(candidate),
      })
    },
    hold: async (repo, subject, candidate) => {
      const corpus = await harness()
      return corpus.holdSubjectTree(repo, subject, {
        workRoot: await root(),
        ...(candidate === undefined ? {} : { candidate: corpus.candidateRef(candidate) }),
      })
    },
  }
}

/** Runs `make` once; every later call gets the same promise, a rejection included. */
function once<T>(make: () => Promise<T>): () => Promise<T> {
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
 * - Provino (`provino jest`): each project's results and transform caches, where the orchestrator
 *   puts them (`defaultCacheDir`): `<rootDir>/node_modules/.cache/provino` when the config names no
 *   `cacheDirectory` and `<cacheDirectory>/provino` when it does (both are listed, since a resolved
 *   config doesn't say which it was, and deleting one that was never made costs nothing), and the
 *   bin's Node compile cache, `<cwd>/node_modules/.cache/provino/compile`, inside the listed `<cwd>` one.
 *
 * No path is in both lists, and neither runner reads the other's caches. Provino's may be nested
 * inside Jest's: with an explicit `cacheDirectory`, `<cacheDirectory>/provino` is inside Jest's
 * `cacheDirectory`, so a cold Jest run deletes it too. That is harmless only because of the
 * protocol's order (`runBench`): every warm round comes before the first cold one, and each runner
 * deletes its own caches right before its cold run, so no warm run ever follows a cold clear.
 * `corpus-suite.test.ts` pins that order. A directory listed twice is listed once.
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
        defaultCacheDir(cwd),
        ...projects.flatMap((project) => [
          defaultCacheDir(project.rootDir),
          defaultCacheDir(project.rootDir, project.cacheDirectory),
        ]),
      ],
      'provino',
    ),
  }
}

/**
 * A path in a held tree's command line as a label that is the same on every machine: anything
 * under the subject's runs directory (the tree, the cache beside it) as
 * `<corpus>/<repo>/runs/<subject>/…`, the packed candidate's `provino` as
 * `<candidate>/node_modules/provino/…`, and anything else by its base name. Real paths and the
 * work root's own spelling both read the same way.
 */
function stableLabel(path: string, repo: string, subject: string): string {
  const slashed = `${path}/`
  const runs = slashed.indexOf(`/runs/${subject}/`)
  if (runs >= 0) return `<corpus>/${repo}${slashed.slice(runs, -1)}`
  const provino = slashed.indexOf('/node_modules/provino/')
  if (provino >= 0) return `<candidate>${slashed.slice(provino, -1)}`
  return `<elsewhere>/${basename(path)}`
}

/**
 * The record's command for a held runner: its working directory, then Node with its own arguments,
 * the bin and the bin's arguments, every path a stable label (`stableLabel`), without the sandbox's
 * wrap (whose profile is a few kilobytes of text and names this machine's paths).
 */
function commandLine(command: HeldCommand, held: HeldTree, repo: string): string {
  const label = (path: string) => stableLabel(path, repo, held.subject)
  const words = ['node', ...command.nodeArgs, label(command.bin), ...command.args]
  return `(cd ${label(held.cwd)} && ${words.join(' ')})`
}

/**
 * The timed subjects of a corpus suite in a held tree: the subject's own Jest as the baseline, then
 * `provino jest` at the tier it runs a project at (`realm`, no flag), each with its own caches and
 * the tree's whole environment, and every run's process group written into the tree's lock; on a
 * dry run Jest again in Provino's place (`dryRunStandIn`). No `-w` is added: each runner keeps
 * its default workers unless the subject's own argv sets them. Jest's runs pass when they exit 0;
 * Provino's when they exit `provinoExitCode`, the exit of the stored candidate run of the same build
 * (default 0), whose failures the R6 read already explained.
 * @public
 */
export function planCorpusSuite(
  held: HeldTree,
  projects: readonly JestProjectDirs[],
  options: {
    readonly configPath: string | undefined
    readonly dryRun: boolean
    /** The corpus repository's id, for the record's command lines. */
    readonly repo: string
    /** The exit code Provino's timed runs must have. Default 0. */
    readonly provinoExitCode?: number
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
      command: commandLine(command, held, options.repo),
      ...(options.configPath === undefined ? {} : { configPath: options.configPath }),
    },
    argv: command.argv,
    cwd: held.cwd,
    env: held.env,
    envOnly: true,
    caches: cacheDirs,
    onGroup: (pgid) => held.recordGroup(pgid),
  })
  const jest = spec(held.jest, { runner: 'jest', isolation: 'runner-default' }, caches.jest)
  if (options.dryRun) return [jest, dryRunStandIn(jest, 'realm')]
  if (held.provino === undefined) {
    throw new BenchError(
      'BENCH_INVALID_SPEC',
      `${held.subject}: the held tree has no provino command, so there is no candidate to time`,
    )
  }
  const provino = spec(held.provino, { runner: 'provino:jest', isolation: 'realm' }, caches.provino)
  return [jest, { ...provino, expectedExitCode: options.provinoExitCode ?? 0 }]
}

/**
 * The R6 read's report as the gate's status parity, by the same rule as a synthetic suite's: it
 * passes when no diff but `passing-assertions` remains (statuses, files and snapshots agree, and no
 * test is in one run only; every compared test's status matched) and something was compared. The share the gate reads is the read's
 * own, over the compared tests (R2's T, as the R6 read and `diff --min` define it): the subject's
 * committed exclusions and flaky list leave tests out exactly as the R6 read leaves them out. So
 * that a read can't pass on what little is left, the tests left out (`leftOut`, with the flaky
 * ones among them and the reference's total) are carried along, and a share over R2's cap fails,
 * the rule G0's gate already holds the committed lists to.
 * @public
 */
export function corpusStatusParity(report: ParityReport): StatusParity {
  const { counts } = report
  const { failing, assertionDiffs } = splitParityDiffs(report.diffs)
  const leftOut = {
    tests: counts.excluded,
    flaky: counts.flaky,
    referenceTotal: counts.referenceTests,
    maxShare: R2_MAX_EXCLUDED_SHARE,
  }
  return {
    candidate: 'provino',
    ok:
      failing.length === 0 &&
      counts.statusMatched === counts.comparedTests &&
      counts.comparedTests > 0 &&
      !overExcludedCap(leftOut),
    referenceTests: counts.comparedTests,
    statusMatched: counts.statusMatched,
    candidateOnlyTests: counts.candidateOnlyTests,
    files: counts.files,
    filesMatched: counts.filesMatched,
    failing,
    assertionDiffs,
    leftOut,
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
  /** The candidate install once `candidate` has made it, for the record; else `undefined`. */
  readonly packed: () => CandidateInstall | undefined
}

/**
 * One kill-check's shared corpus state over `host`.
 * @public
 */
export function corpusRun(host: CorpusHost): CorpusRun {
  let packed: CandidateInstall | undefined
  return {
    host,
    probe: once(() => host.probe()),
    candidate: once(async () => {
      packed = await host.prepareCandidate()
      return packed
    }),
    packed: () => packed,
  }
}

/**
 * The R6 read of a subject as the gate's parity, with the read's own line and warnings logged, and
 * the exit code of the candidate run it read (`undefined` when the read threw or the run's exit
 * is not known). A read that throws is an unavailable parity, which fails the gate closed.
 */
async function readCorpusParity(
  run: CorpusRun,
  repo: CorpusRepo,
  subject: CorpusSubject,
  candidate: CandidateInstall,
  log: (line: string) => void,
): Promise<{ readonly parity: StatusParity; readonly exitCode: number | undefined }> {
  let exitCode: number | undefined
  const parity = await parityOrUnavailable(async () => {
    const read = await run.host.readCandidate(repo, subject, candidate)
    log(
      `R6 read (${read.ran ? 'ran the candidate' : 'kept the candidate run of this build'}): ${read.line}`,
    )
    for (const warning of read.warnings) log(warning)
    exitCode = read.exitCode ?? undefined
    return corpusStatusParity(read.report)
  })
  return { parity, exitCode }
}

/**
 * The exit Provino's timed runs are held to: the R6 read's candidate run's, said in a line. With no
 * known exit (the read failed, or its run ended on a signal) they must exit 0, the plain rule, and
 * the line says why.
 */
function provinoExitRule(exitCode: number | undefined, log: (line: string) => void): number {
  if (exitCode === undefined) {
    log(
      "the exit code of this build's stored candidate run is not known, so provino jest's timed runs must exit 0",
    )
    return 0
  }
  log(
    `provino jest's timed runs count when they exit ${exitCode}, the exit of this build's stored candidate run (the R6 read); any other exit voids the suite`,
  )
  return exitCode
}

/**
 * Measures one corpus suite: the subject (it must be installed), the sandbox probe (once per
 * command), the packed candidate (once per command) and the R6 read, then one held tree for every
 * timed run (`--showConfig` first, untimed, for the cache list), released afterwards whatever
 * happened. Provino's timed runs count when they exit as the read's candidate run did (exit 0 when
 * that is not known). On a dry run there is no candidate and no read. The read is handed to `onParity` as
 * soon as it exists, so a suite whose runs then fail keeps it; a read that throws is an unavailable
 * parity, which fails the gate closed, and the runs still happen. A timed run may take the longer
 * of the command's `timeoutMs` and the subject's own run timeout (`HeldTree.timeoutMs`, what its
 * reference runs get). Anything else that fails throws, and the caller reports the suite as failed.
 * @public
 */
export async function measureCorpusSuite(
  name: string,
  context: {
    readonly run: CorpusRun
    readonly dryRun: boolean
    readonly timeoutMs: number
    readonly exec?: ExecProcess
    readonly onRun: (event: RunEvent) => void
    readonly onParity: (parity: StatusParity) => void
    readonly log: (line: string) => void
  },
): Promise<{
  readonly results: readonly BenchResult[]
  /**
   * This suite's Jest version as `jest@<suite>` and, when Provino was timed, the exit its runs were
   * held to as `provino-exit@<suite>`, for the record's `machine.runners`.
   */
  readonly runners: Readonly<Record<string, string>>
}> {
  const { run, dryRun, log } = context
  const { repo, subject } = await run.host.subject(name)
  await run.host.requireInstalled(repo)
  for (const line of await run.probe()) log(`probe: ${line}`)
  let candidate: CandidateInstall | undefined
  let provinoExitCode: number | undefined
  if (!dryRun) {
    candidate = await run.candidate()
    const read = await readCorpusParity(run, repo, subject, candidate, log)
    context.onParity(read.parity)
    provinoExitCode = provinoExitRule(read.exitCode, log)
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
      repo: repo.id,
      ...(provinoExitCode === undefined ? {} : { provinoExitCode }),
    })
    // R6 fixes 10 warm and 5 cold runs, so the defaults are used and no count is passed.
    const results = await runBench({
      benchId: name,
      subjects,
      timeoutMs: Math.max(context.timeoutMs, held.timeoutMs),
      ...(context.exec === undefined ? {} : { exec: context.exec }),
      onRun: context.onRun,
    })
    return {
      results,
      runners: {
        [`jest@${name}`]: held.jest.version,
        ...(provinoExitCode === undefined
          ? {}
          : { [`provino-exit@${name}`]: String(provinoExitCode) }),
      },
    }
  } finally {
    await held.release()
  }
}
