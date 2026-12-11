// `provino-bench profile <r6 repo>`: one run of an R6 corpus subject under `node --cpu-prof`, in a
// tree held exactly as the kill-check's corpus suites hold theirs (`holdSubjectTree`: the frozen
// install cloned once, `prepare` run once and untimed, the harness's isolation around every run,
// the sandbox probe first). Provino is the kill-check's candidate (the packed, installed build, as
// `provino jest` with the subject's argv less `provinoRefuses`, at its default tier); Jest is the
// repository's own. The profiles are written inside the held tree's run directory, which the
// isolation lets a run write, and copied to the output directory after the run, so nothing outside
// the sandbox's writable set is written by the profiled processes.
import { existsSync } from 'node:fs'
import { cp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { type ProcessResult, readRunEnvironment } from '@provino/harness'
import type { CandidateInstall, HeldCommand, HeldTree } from '@provino/harness/corpus'
import type { CliCommand } from '../cli-args.ts'
import type { CliIo } from '../commands.ts'
import { type CorpusHost, corpusCaches, defaultCorpusHost } from '../corpus-suite.ts'
import { readRunRef } from '../environment.ts'
import { BenchError } from '../errors.ts'
import { type ExecRequest, exitCodeOf, runPlanned, TIMEOUT_EXIT_CODE } from '../exec.ts'
import { errorMessage } from '../internal/guards.ts'
import { prepareOutput } from '../output.ts'
import { stampOf } from '../report.ts'
import { cacheDirProblem, clearCache } from '../run-bench.ts'
import { DEFAULT_PATHS } from '../suites.ts'
import type { CorpusProfileRunner } from './options.ts'
import type { PhaseRoots } from './phases.ts'
import { readRegions, regionNotes, writeRegions } from './regions.ts'
import { digestProfiles, type ProfileDeps, readFacts } from './run.ts'
import { formatProfileSummary, mergeDigests, type ProfileMeta, type RunFacts } from './summary.ts'

type ProfileCommand = Extract<CliCommand, { readonly command: 'profile' }>
type CorpusTarget = Extract<ProfileCommand['target'], { kind: 'corpus' }>

/**
 * What a corpus profile needs besides `profile`'s own seams: the corpus (the manifest, the install
 * record, the probe, the packed candidate and the held tree) and the process runner, both of which
 * a test replaces so nothing runs.
 * @public
 */
export interface CorpusProfileDeps extends ProfileDeps {
  readonly corpus?: CorpusHost
  readonly run?: (
    request: Pick<ExecRequest, 'argv' | 'cwd' | 'env' | 'envOnly' | 'onGroup'>,
    timeoutMs: number,
  ) => Promise<ProcessResult>
}

/** The directory, inside the held tree's run directory, a profiled run writes into. */
const PROFILE_DIR = 'profile'

/**
 * The runner's worker flags for a profiled corpus run: `--maxWorkers=<n>` when given, which both
 * runners take; without it Jest runs in band (its forked workers can hang under `--cpu-prof`) and
 * `provino jest` keeps its default workers.
 * @public
 */
export function corpusWorkerArgs(
  runner: CorpusProfileRunner,
  maxWorkers: number | undefined,
): readonly string[] {
  if (maxWorkers !== undefined) return [`--maxWorkers=${maxWorkers}`]
  return runner === 'jest' ? ['--runInBand'] : []
}

/**
 * How the runner's processes were laid out, for the summary's header line.
 * @public
 */
export function corpusWorkersMode(
  runner: CorpusProfileRunner,
  maxWorkers: number | undefined,
): string {
  if (maxWorkers !== undefined) return `--maxWorkers=${maxWorkers}`
  return runner === 'jest' ? 'in band (1 process)' : 'default workers'
}

/**
 * A held command's `argv` with `nodeArgs` given to Node, after its own arguments' place and before
 * the bin, inside the isolation's wrap: Node's flags must reach Node, not the wrap or the bin.
 * @public
 */
export function withNodeArgs(command: HeldCommand, nodeArgs: readonly string[]): readonly string[] {
  const at = command.argv.lastIndexOf(command.bin)
  if (at < 0) {
    throw new BenchError(
      'BENCH_INVALID_SPEC',
      `the held command ${command.argv.join(' ')} does not run its bin ${command.bin}`,
    )
  }
  const start = at - command.nodeArgs.length
  return [...command.argv.slice(0, start), ...nodeArgs, ...command.argv.slice(start)]
}

/** What the run in the held tree left: the run itself, its report's facts and the notes it raised. */
interface HeldOutcome {
  readonly run: ProcessResult
  readonly facts: RunFacts | undefined
  readonly version: string
  readonly notes: readonly string[]
}

/**
 * The profiled run in a held tree: the cache list from Jest's `--showConfig`, a warm-up run or the
 * runner's caches deleted, then the run with `--cpu-prof` into the tree's run directory and Jest's
 * JSON report beside it, both copied to `outDir` before the tree is released.
 */
async function profileHeld(
  held: HeldTree,
  target: CorpusTarget,
  options: {
    readonly outDir: string
    readonly intervalUs: number
    readonly timeoutMs: number
    readonly run: NonNullable<CorpusProfileDeps['run']>
    readonly io: CliIo
  },
): Promise<HeldOutcome> {
  const { io, outDir } = options
  const command = target.runner === 'jest' ? held.jest : held.provino
  if (command === undefined) {
    throw new BenchError(
      'BENCH_INVALID_SPEC',
      `${held.subject}: the held tree has no provino command, so there is no candidate to profile`,
    )
  }
  io.err(
    `holding ${held.subject}'s tree at ${held.tree} (clone ${held.cloneMs} ms, prepare ${held.prepareMs} ms, local, not profiled)`,
  )
  const caches = corpusCaches(await held.jestProjects(), held.cwd)[target.runner]
  if (target.cache === 'cold') {
    for (const { path } of caches) {
      const problem = cacheDirProblem(path, { cwd: held.cwd })
      if (problem !== undefined) {
        throw new BenchError('BENCH_CACHE_CLEAR_FAILED', `cache dir ${path} ${problem}`)
      }
    }
  }
  const workDir = join(held.runDir, PROFILE_DIR)
  const cpuIn = join(workDir, 'cpu')
  const reportIn = join(workDir, 'report.json')
  await rm(workDir, { recursive: true, force: true })
  await mkdir(cpuIn, { recursive: true })
  const workers = corpusWorkerArgs(target.runner, target.maxWorkers)
  // A run may take as long as the subject's own reference run would, as a kill-check's timed run.
  const timeoutMs = Math.max(options.timeoutMs, held.timeoutMs)
  const request = (argv: readonly string[]) => ({
    argv,
    cwd: held.cwd,
    env: held.env,
    envOnly: true,
    onGroup: (pgid: number) => held.recordGroup(pgid),
  })
  const notes: string[] = []
  if (target.cache === 'warm') {
    const warm = await options.run(request([...command.argv, ...workers]), timeoutMs)
    if (warm.exitCode !== 0 || warm.timedOut) {
      notes.push(
        `the unprofiled warm-up run exited ${warm.timedOut ? TIMEOUT_EXIT_CODE : exitCodeOf(warm.exitCode, warm.signal)}`,
      )
    }
  } else {
    for (const { path } of caches) await clearCache(path)
  }
  const profiled = [
    ...withNodeArgs(command, [
      '--cpu-prof',
      `--cpu-prof-dir=${cpuIn}`,
      `--cpu-prof-interval=${options.intervalUs}`,
    ]),
    ...workers,
    // Both runners write Jest's JSON report, so a profiled pair pays the same for it.
    '--json',
    `--outputFile=${reportIn}`,
  ]
  const run = await options.run(request(profiled), timeoutMs)
  // Out of the tree before it is released: `release` leaves the run directory, but the next hold
  // of the subject empties it.
  await cp(cpuIn, join(outDir, 'cpu'), { recursive: true })
  const reportPath = join(outDir, 'report.json')
  if (existsSync(reportIn)) await cp(reportIn, reportPath)
  const facts = await readFacts(target.runner === 'jest' ? 'jest' : 'provino', reportPath, true, {
    rootDir: held.cwd,
    suite: held.subject,
    version: command.version,
  })
  return { run, facts, version: command.version, notes }
}

/**
 * Where Provino's frames are, for the phase rows: the `dist` of the packed `provino` the held tree
 * runs (its bin's directory), with the bundle's region map read from it before the run.
 */
async function packedRoots(held: HeldTree): Promise<PhaseRoots> {
  if (held.provino === undefined) {
    throw new BenchError(
      'BENCH_INVALID_SPEC',
      `${held.subject}: the held tree has no provino command, so there is no candidate to profile`,
    )
  }
  const root = dirname(await realpath(held.provino.bin))
  return { kind: 'built', root, regions: await readRegions(root) }
}

/**
 * The `profile` command for an R6 corpus subject: the subject (it must be installed at its pin),
 * the sandbox probe, the packed candidate (for `--runner provino`; a missing or stale `dist` is
 * refused), one held tree, and one profiled run in it, then the summary of `profile` with the
 * module evaluation by package. Never a result: `local`. Returns 0 when the run passed and a
 * summary was written, 1 when the run failed (the summary still names it). A run that wrote no
 * profile, or (Provino) no worker profile, is `BENCH_PROFILE_INVALID`. The held tree is released
 * and its profile directory removed whatever happened.
 * @public
 */
export async function profileCorpusCommand(
  command: ProfileCommand & { readonly target: CorpusTarget },
  io: CliIo,
  deps: CorpusProfileDeps = {},
): Promise<number> {
  const paths = deps.paths ?? DEFAULT_PATHS
  const { target } = command
  const now = deps.now?.()
  const ref = readRunRef({ cwd: paths.repoRoot, ...(now === undefined ? {} : { now }) })
  const provino = target.runner === 'provino'
  const bin = provino ? 'packed' : 'n/a'
  const outDir = resolve(
    command.out ??
      join(
        paths.resultsDir,
        'profiles',
        `${stampOf(ref)}-${target.repo}-${target.runner}${provino ? '-realm-packed' : '-n-a'}-${ref.sha.slice(0, 7)}`,
      ),
  )
  await prepareOutput(outDir, 'directory')
  const host = deps.corpus ?? defaultCorpusHost()
  const { repo, subject } = await host.subject(target.repo)
  await host.requireInstalled(repo)
  for (const line of await host.probe()) io.err(`probe: ${line}`)
  let candidate: CandidateInstall | undefined
  if (provino) candidate = await host.prepareCandidate()
  await mkdir(outDir, { recursive: true })

  const held = await host.hold(repo, subject, candidate)
  let roots: PhaseRoots | undefined
  let outcome: HeldOutcome
  try {
    if (provino) roots = await packedRoots(held)
    outcome = await profileHeld(held, target, {
      outDir,
      intervalUs: command.intervalUs,
      timeoutMs: command.timeoutMs,
      run: deps.run ?? runPlanned,
      io,
    })
  } finally {
    await rm(join(held.runDir, PROFILE_DIR), { recursive: true, force: true })
    await held.release()
  }
  const { run } = outcome
  const cpuDir = join(outDir, 'cpu')
  const exitCode = run.timedOut ? TIMEOUT_EXIT_CODE : exitCodeOf(run.exitCode, run.signal)
  const digests = await digestProfiles(cpuDir, roots, paths.repoRoot, provino ? undefined : 'jest')
  if (digests.length === 0) {
    throw new BenchError(
      'BENCH_PROFILE_INVALID',
      run.timedOut
        ? `the run timed out after ${command.timeoutMs} ms, so no profile was flushed in ${cpuDir}. Output tail:\n${run.output}`
        : `the run wrote no .cpuprofile in ${cpuDir}: --cpu-prof was not applied (exit ${exitCode}). Output tail:\n${run.output}`,
    )
  }
  const problems: string[] = []
  if (run.timedOut) problems.push('timed out and was killed')
  else if (exitCode !== 0) problems.push(`exited ${exitCode}`)
  if (outcome.facts === undefined) problems.push('wrote no readable report')
  else if (!outcome.facts.success) problems.push('reported failure')
  const workers = corpusWorkersMode(target.runner, target.maxWorkers)
  const notes = [
    `corpus subject ${subject.id}, in a tree held as the kill-check holds it, under the harness's isolation`,
    provino
      ? `provino jest ${outcome.version}, the packed build${candidate === undefined ? '' : ` (install ${candidate.key})`}, at its default tier (realm), with the subject's argv less provinoRefuses; ${workers}`
      : `the repository's own Jest ${outcome.version}, with its own config and argv; ${workers}`,
    `to compare the two runners, profile both with the same --maxWorkers (Jest runs in band without it, provino jest with its default workers)`,
    ...(roots?.regions === undefined ? [] : regionNotes(roots.regions)),
    ...outcome.notes,
  ]
  const meta: ProfileMeta = {
    environment: readRunEnvironment(
      provino ? { provino: outcome.version } : { jest: outcome.version },
    ),
    ref,
    target: target.repo,
    runner: provino ? 'provino jest (corpus)' : 'jest (corpus)',
    bin,
    cache: target.cache,
    pool: workers,
    intervalUs: command.intervalUs,
    roots,
    repoRoot: paths.repoRoot,
    failure: problems.length === 0 ? undefined : problems.join('; '),
    notes,
  }
  const summary = mergeDigests(digests, outcome.facts, run.wallMs, meta)
  if (roots !== undefined && summary.workers === 0) {
    throw new BenchError(
      'BENCH_PROFILE_INVALID',
      `the run wrote no worker profile (${digests.length} profile files): the workers did not take --cpu-prof from the coordinator's execArgv, or no file ran`,
    )
  }
  const lines = formatProfileSummary(summary)
  try {
    await Promise.all([
      writeFile(join(outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`),
      writeFile(join(outDir, 'summary.txt'), `${lines.join('\n')}\n`),
      ...(roots?.regions === undefined ? [] : [writeRegions(outDir, roots.regions)]),
    ])
  } catch (cause) {
    throw new BenchError(
      'BENCH_OUT_WRITE_FAILED',
      `could not write the summary in ${outDir}: ${errorMessage(cause)}`,
      { cause },
    )
  }
  for (const line of lines) io.out(line)
  io.out(`wrote ${outDir}`)
  return problems.length === 0 ? 0 : 1
}
