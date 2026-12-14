// `provino-bench profile <r6 repo>`: one run of an R6 corpus subject under `node --cpu-prof`, in a
// tree held exactly as the kill-check's corpus suites hold theirs (`holdSubjectTree`: the frozen
// install cloned once, `prepare` run once and untimed, the harness's isolation around every run,
// the sandbox probe first). Provino is the kill-check's candidate (the packed, installed build, as
// `provino jest` with the subject's argv less `provinoRefuses`, at its default tier); Jest is the
// repository's own. The profiles are written inside the held tree's run directory, which the
// isolation lets a run write, and copied to the output directory after the run, so nothing outside
// the sandbox's writable set is written by the profiled processes.
import { existsSync } from 'node:fs'
import { cp, mkdir, realpath, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { type ProcessResult, readRunEnvironment } from '@provino/harness'
import type { CandidateInstall, HeldCommand, HeldTree } from '@provino/harness/corpus'
import type { BenchExpectedExit } from '@provino/types'
import type { CliCommand } from '../cli-args.ts'
import type { CliIo } from '../commands.ts'
import {
  type CorpusHost,
  corpusCaches,
  defaultCorpusHost,
  heldRequest,
  provinoExitRuleLine,
  requireProvino,
  storedRunExit,
} from '../corpus-suite.ts'
import { readRunRef } from '../environment.ts'
import { BenchError } from '../errors.ts'
import { type ExecRequest, processExitCode, runPlanned } from '../exec.ts'
import { errorMessage } from '../internal/guards.ts'
import { prepareOutput } from '../output.ts'
import { assertClearableCaches, clearCaches } from '../run-bench.ts'
import { DEFAULT_PATHS } from '../suites.ts'
import { evaluationRuleFor } from './evaluation.ts'
import type { CorpusProfileRunner } from './options.ts'
import type { PhaseRoots } from './phases.ts'
import { readRegions } from './regions.ts'
import { buildNotes, defaultProfileDir, finishProfile, type ProfileDeps } from './run.ts'

type ProfileCommand = Extract<CliCommand, { readonly command: 'profile' }>
type CorpusTarget = Extract<ProfileCommand['target'], { kind: 'corpus' }>

/**
 * What a corpus profile needs besides `profile`'s own seams: the corpus (the manifest, the install
 * record, the probe, the packed candidate, the R6 read and the held tree) and the process runner,
 * both of which a test replaces so nothing runs.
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

/** What differs between the two runners a corpus subject is profiled under. */
const RUNNERS: Readonly<
  Record<
    CorpusProfileRunner,
    {
      /** The summary's `bin`. */
      readonly bin: string
      /** The default output directory's name after the runner's. */
      readonly outParts: readonly string[]
      /** The summary's `runner`. */
      readonly label: string
      /** The held tree's command for it. */
      readonly command: (held: HeldTree) => HeldCommand
    }
  >
> = {
  provino: {
    bin: 'packed',
    outParts: ['realm', 'packed'],
    label: 'provino jest (corpus)',
    command: (held) => requireProvino(held, 'profile'),
  },
  jest: {
    bin: 'n/a',
    outParts: ['n-a'],
    label: 'jest (corpus)',
    command: (held) => held.jest,
  },
}

/**
 * The runner's worker flags for a profiled corpus run and how the summary's header names them:
 * `--maxWorkers=<n>` when given, which both runners take; without it Jest runs in band (its forked
 * workers can hang under `--cpu-prof`) and `provino jest` keeps its default workers.
 * @public
 */
export function corpusWorkers(
  runner: CorpusProfileRunner,
  maxWorkers: number | undefined,
): { readonly args: readonly string[]; readonly label: string } {
  if (maxWorkers !== undefined) {
    const flag = `--maxWorkers=${maxWorkers}`
    return { args: [flag], label: flag }
  }
  return runner === 'jest'
    ? { args: ['--runInBand'], label: 'in band (1 process)' }
    : { args: [], label: 'default workers' }
}

/** The flags a profiled run adds, which the subject's own argv must not already set. */
const ADDED_FLAGS = [
  ['--json'],
  ['--outputFile'],
  ['--maxWorkers', '-w'],
  ['--runInBand', '-i'],
] as const

/**
 * Refuses (`BENCH_INVALID_SPEC`) a subject whose own argv already sets a flag the profiled run
 * adds (the report flags, the worker flags), so the run never has two of one, whichever wins.
 * @public
 */
export function checkAddedFlags(command: HeldCommand, subject: string): void {
  for (const names of ADDED_FLAGS) {
    const found = command.args.find((arg) =>
      names.some((name) => arg === name || arg.startsWith(`${name}=`)),
    )
    if (found !== undefined) {
      throw new BenchError(
        'BENCH_INVALID_SPEC',
        `${subject}'s argv already has ${found}, which a profiled run sets itself (--json, --outputFile, and --maxWorkers or --runInBand)`,
      )
    }
  }
}

/** What the run in the held tree left: the run itself, its report's path and the notes it raised. */
interface HeldOutcome {
  readonly run: ProcessResult
  readonly reportPath: string
  readonly version: string
  readonly notes: readonly string[]
  /** The tree's real path, taken before the run: the release removes the tree. */
  readonly rootDir: string
}

/**
 * The profiled run in a held tree: a warm-up run, or the runner's caches deleted (from Jest's
 * `--showConfig`, which only a cold profile runs), then the run with `--cpu-prof` into the tree's
 * run directory and Jest's JSON report beside it, both copied to `outDir` before the tree is
 * released. The warm-up gives Node exactly the profiled run's arguments, `--cpu-prof-dir`
 * included: Provino's worker key hashes the workers' `execArgv`, so a warm-up under other flags
 * would leave the profiled run no start cost or plan to read (it would always ramp, as no timed
 * warm run does). The directory is emptied after the warm-up, so only the profiled run's profiles
 * are summarized.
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
  const rootDir = await realpath(held.cwd)
  const command = RUNNERS[target.runner].command(held)
  checkAddedFlags(command, held.subject)
  io.err(
    `holding ${held.subject}'s tree at ${held.tree} (clone ${held.cloneMs} ms, prepare ${held.prepareMs} ms, local, not profiled)`,
  )
  // The held tree's run directory is emptied when the tree is held, so this one is new.
  const workDir = join(held.runDir, PROFILE_DIR)
  const cpuIn = join(workDir, 'cpu')
  const reportIn = join(workDir, 'report.json')
  await mkdir(cpuIn, { recursive: true })
  const workers = corpusWorkers(target.runner, target.maxWorkers).args
  // A run may take as long as the subject's own reference run would, as a kill-check's timed run.
  const timeoutMs = Math.max(options.timeoutMs, held.timeoutMs)
  const notes: string[] = []
  const nodeArgs = [
    '--cpu-prof',
    `--cpu-prof-dir=${cpuIn}`,
    `--cpu-prof-interval=${options.intervalUs}`,
    ...command.nodeArgs,
  ]
  if (target.cache === 'warm') {
    const warm = await options.run(
      heldRequest(held, command.argvWith({ nodeArgs, args: [...command.args, ...workers] })),
      timeoutMs,
    )
    if (warm.exitCode !== 0 || warm.timedOut) {
      notes.push(`the warm-up run exited ${processExitCode(warm)}`)
    }
    // The warm-up's own profiles are not the profiled run's.
    await rm(cpuIn, { recursive: true, force: true })
    await mkdir(cpuIn, { recursive: true })
  } else {
    const caches = corpusCaches(await held.jestProjects(), held.cwd)[target.runner]
    assertClearableCaches(caches, held.cwd)
    await clearCaches(caches)
  }
  const profiled = command.argvWith({
    nodeArgs,
    // Both runners write Jest's JSON report, so a profiled pair pays the same for it.
    args: [...command.args, ...workers, '--json', `--outputFile=${reportIn}`],
  })
  const run = await options.run(heldRequest(held, profiled), timeoutMs)
  // Out of the tree before it is released: `release` leaves the run directory, but the next hold
  // of the subject empties it.
  await cp(cpuIn, join(outDir, 'cpu'), { recursive: true })
  const reportPath = join(outDir, 'report.json')
  if (existsSync(reportIn)) await cp(reportIn, reportPath)
  return { run, reportPath, version: command.version, notes, rootDir }
}

/**
 * Where Provino's frames are, for the phase rows: the `dist` of the packed `provino` the held tree
 * runs (its bin's directory), with the bundle's region map read from it before the run.
 */
async function packedRoots(held: HeldTree): Promise<PhaseRoots> {
  const root = dirname(await realpath(requireProvino(held, 'profile').bin))
  return { kind: 'built', root, regions: await readRegions(root) }
}

/**
 * The stored candidate run of this build that a Provino profile's run may match instead of exiting
 * 0, read through the host as the kill-check reads it (the R6 read; it runs the candidate when no
 * current run is stored). A read that fails leaves the plain rule, exit 0, and says why.
 */
async function storedExpectedExit(
  host: CorpusHost,
  context: Parameters<CorpusHost['readCandidate']>,
  io: CliIo,
): Promise<{ readonly expected: BenchExpectedExit | undefined; readonly note: string }> {
  try {
    const read = await host.readCandidate(...context)
    io.err(
      `R6 read (${read.ran ? 'ran the candidate' : 'kept the candidate run of this build'}): ${read.line}`,
    )
    const expected = storedRunExit(read)
    return { expected, note: provinoExitRuleLine(expected) }
  } catch (error) {
    return {
      expected: undefined,
      note: `the stored candidate run of this build could not be read (${errorMessage(error)}), so the profiled run must exit 0`,
    }
  }
}

/**
 * The `profile` command for an R6 corpus subject: the subject (it must be installed at its pin),
 * the sandbox probe, the packed candidate and the stored candidate run its exit is held to (for
 * `--runner provino`; a missing or stale `dist` is refused), one held tree, and one profiled run
 * in it, then the summary of `profile` with the module evaluation by package. Never a result:
 * `local`. Returns 0 when the run passed (Jest: exit 0; Provino: exit 0 or a match of the stored
 * run, `passed`) and a summary was written, 1 when it did not (the summary still names it). A run
 * that wrote no profile, or (Provino) no worker profile, is `BENCH_PROFILE_INVALID`. The held tree
 * is released and its profile directory removed whatever happened, and an output directory left
 * half-filled by a failure is removed, so the same `--out` works again.
 * @public
 */
export async function profileCorpusCommand(
  command: ProfileCommand & { readonly target: CorpusTarget },
  io: CliIo,
  deps: CorpusProfileDeps = {},
): Promise<number> {
  const paths = deps.paths ?? DEFAULT_PATHS
  const { target } = command
  const runner = RUNNERS[target.runner]
  const provino = target.runner === 'provino'
  const now = deps.now?.()
  const ref = readRunRef({ cwd: paths.repoRoot, ...(now === undefined ? {} : { now }) })
  const outDir = resolve(
    command.out ?? defaultProfileDir(paths, ref, [target.repo, target.runner, ...runner.outParts]),
  )
  await prepareOutput(outDir, 'directory')
  try {
    const host = deps.corpus ?? defaultCorpusHost()
    const { repo, subject } = await host.subject(target.repo)
    await host.requireInstalled(repo)
    for (const line of await host.probe()) io.err(`probe: ${line}`)
    let candidate: CandidateInstall | undefined
    let stored: Awaited<ReturnType<typeof storedExpectedExit>> | undefined
    if (provino) {
      candidate = await host.prepareCandidate()
      stored = await storedExpectedExit(host, [repo, subject, candidate], io)
    }
    await mkdir(outDir, { recursive: true })

    const held = await host.hold(repo, subject, candidate)
    const cleanupNotes: string[] = []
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
      try {
        await rm(join(held.runDir, PROFILE_DIR), { recursive: true, force: true })
      } catch (error) {
        cleanupNotes.push(
          `the profile directory in the held tree could not be removed: ${errorMessage(error)}`,
        )
      } finally {
        await held.release()
      }
    }
    const workers = corpusWorkers(target.runner, target.maxWorkers).label
    const notes = [
      `corpus subject ${subject.id}, in a tree held as the kill-check holds it, under the harness's isolation`,
      candidate === undefined
        ? `the repository's own Jest ${outcome.version}, with its own config and argv; ${workers}`
        : `provino jest ${outcome.version}, the packed build (install ${candidate.key}), at its default tier (realm), with the subject's argv less provinoRefuses; ${workers}`,
      'to compare the two runners, profile both with the same --maxWorkers (Jest runs in band without it, provino jest with its default workers)',
      ...(roots === undefined ? [] : await buildNotes(roots)),
      ...(stored === undefined ? [] : [stored.note]),
      ...outcome.notes,
      ...cleanupNotes,
    ]
    return await finishProfile({
      io,
      outDir,
      cpuDir: join(outDir, 'cpu'),
      run: outcome.run,
      timeoutMs: command.timeoutMs,
      report: {
        runner: provino ? 'provino' : 'jest',
        path: outcome.reportPath,
        viaJest: true,
        jest: { rootDir: outcome.rootDir, suite: held.subject, version: outcome.version },
      },
      meta: {
        environment: readRunEnvironment(
          provino ? { provino: outcome.version } : { jest: outcome.version },
        ),
        ref,
        target: target.repo,
        runner: runner.label,
        bin: runner.bin,
        cache: target.cache,
        pool: workers,
        intervalUs: command.intervalUs,
        roots,
        evaluation: evaluationRuleFor(provino ? 'provino' : 'jest', roots),
        repoRoot: paths.repoRoot,
        notes,
      },
      ...(stored?.expected === undefined ? {} : { expectedExit: stored.expected }),
    })
  } catch (error) {
    await rm(outDir, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}
