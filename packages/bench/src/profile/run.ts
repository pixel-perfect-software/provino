import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { convertJest, HarnessError, readRunEnvironment } from '@provino/harness'
import { readParsedReport, reportArgs } from '../check.ts'
import type { CliCommand } from '../cli-args.ts'
import type { CliIo } from '../commands.ts'
import { readRunRef } from '../environment.ts'
import { BenchError } from '../errors.ts'
import { exitCodeOf, runPlanned, TIMEOUT_EXIT_CODE } from '../exec.ts'
import { errorMessage } from '../internal/guards.ts'
import { prepareOutput } from '../output.ts'
import { stampOf } from '../report.ts'
import { cacheDirProblem, clearCache } from '../run-bench.ts'
import {
  type BenchPaths,
  DEFAULT_PATHS,
  describeWrite,
  planRunner,
  type RunnerPlan,
  runsAsJest,
  writeSuite,
} from '../suites.ts'
import { parseCpuProfile } from './cpuprofile.ts'
import type { ProfileRunner } from './options.ts'
import type { PhaseRoots } from './phases.ts'
import { readRegions, regionNotes, writeRegions } from './regions.ts'
import {
  digestProfile,
  factsOfRun,
  formatProfileSummary,
  mergeDigests,
  type ProfileDigest,
  type ProfileMeta,
  type RunFacts,
} from './summary.ts'

/**
 * Test seams: where the repository, the generated suites and the results live.
 * @public
 */
export interface ProfileDeps {
  readonly paths?: BenchPaths
  readonly now?: () => Date
}

/** The root `package.json` script that runs this repository's own tests on the pinned runner. */
const SELF_SCRIPT = 'test:provino'

type ProfileCommand = Extract<CliCommand, { readonly command: 'profile' }>
type SuiteTarget = Extract<ProfileCommand['target'], { kind: 'suite' }>
type OwnTarget = Exclude<ProfileCommand['target'], { kind: 'corpus' }>

/**
 * The command `profile --self` runs: the root `package.json`'s `test:provino` script
 * (`node <bin> <arguments>`), split on spaces, with the bin made absolute. A repository with no
 * such script is `BENCH_RUNNER_NOT_FOUND`.
 * @public
 */
export function selfCommand(repoRoot: string): {
  readonly cli: string
  readonly args: readonly string[]
} {
  let script: unknown
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))
    const scripts =
      typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, 'scripts') : undefined
    script =
      typeof scripts === 'object' && scripts !== null
        ? Reflect.get(scripts, SELF_SCRIPT)
        : undefined
  } catch {
    // reported below
  }
  const [node, bin, ...args] = typeof script === 'string' ? script.split(' ').filter(Boolean) : []
  if (node !== 'node' || bin === undefined) {
    throw new BenchError(
      'BENCH_RUNNER_NOT_FOUND',
      `${join(repoRoot, 'package.json')} has no \`${SELF_SCRIPT}\` script of the form \`node <bin> <arguments>\` (profile --self runs it)`,
    )
  }
  return { cli: join(repoRoot, bin), args }
}

/**
 * The runner's own flags for a profiled run. Jest runs in band unless `--maxWorkers` asks for
 * workers, because `--cpu-prof` can leave its forked workers stuck (see `NOTES.md`).
 * @public
 */
export function profiledArgs(command: SuiteTarget): readonly string[] {
  const { runner, maxWorkers } = command
  if (runner === 'jest')
    return maxWorkers === undefined ? ['--runInBand'] : [`--maxWorkers=${maxWorkers}`]
  return [...(maxWorkers === undefined ? [] : ['--maxWorkers', String(maxWorkers)])]
}

/**
 * What the summary's header line says about the pool: a Jest profile in band names it, so its
 * shares aren't read as a coordinator/worker split.
 * @public
 */
export function profiledPool(command: SuiteTarget): string {
  if (command.runner === 'jest' && command.maxWorkers === undefined) return 'in band (1 process)'
  return command.pool ?? 'runner default'
}

/**
 * The plan of a profiled suite run: the runner's own plan, with the report and profiling flags, at
 * the isolation tier `--isolation` chose (its config file; the suite's default without it).
 * @public
 */
export function profiledPlan(
  target: SuiteTarget,
  paths: BenchPaths,
  reportPath: string,
): RunnerPlan {
  return planRunner(target.suite, target.runner, {
    paths,
    bin: target.bin,
    // The pool goes through the plan, which names it as the runner's command does.
    extraArgs: [
      ...reportArgs(target.runner, reportPath, runsViaJest(target)),
      ...profiledArgs(target),
    ],
    ...(target.isolation === undefined ? {} : { isolation: target.isolation }),
    ...(target.pool === undefined ? {} : { pool: target.pool }),
  })
}

/** A jsdom suite at the realm tier runs `provino jest`, which writes Jest's JSON report. */
function runsViaJest(target: SuiteTarget): boolean {
  return runsAsJest(target.suite, target.runner, target.isolation ?? 'registry')
}

type Launch = Pick<RunnerPlan, 'argv' | 'cwd' | 'env'>

function profiled(launch: Launch, cpuDir: string, intervalUs: number): Launch {
  const [node = process.execPath, ...rest] = launch.argv
  return {
    ...launch,
    argv: [
      node,
      '--cpu-prof',
      `--cpu-prof-dir=${cpuDir}`,
      `--cpu-prof-interval=${intervalUs}`,
      ...rest,
    ],
  }
}

/**
 * Every `.cpuprofile` in `cpuDir`, digested one at a time: each is parsed, digested and dropped, so
 * a run's profiles (tens of megabytes each for a long run) are never all in memory together. A Jest
 * run (`runner`) has its module evaluation read too.
 * @public
 */
export async function digestProfiles(
  cpuDir: string,
  roots: PhaseRoots | undefined,
  repoRoot: string,
  runner?: 'jest',
): Promise<readonly ProfileDigest[]> {
  const names = (await readdir(cpuDir)).filter((name) => name.endsWith('.cpuprofile')).sort()
  const digests: ProfileDigest[] = []
  for (const name of names) {
    const profile = parseCpuProfile(await readFile(join(cpuDir, name), 'utf8'), name)
    digests.push(digestProfile(profile, roots, repoRoot, runner))
  }
  return digests
}

/**
 * What the run's own report says. Provino's is its `NormalizedRun`; Jest's JSON (Jest's own run,
 * or `provino jest`'s) is converted to one (rooted at the suite's tree), so all give the same facts.
 * `undefined` when the report is missing or unreadable.
 * @public
 */
export async function readFacts(
  runner: ProfileRunner,
  path: string,
  viaJest: boolean,
  jest: { readonly rootDir: string; readonly suite: string; readonly version: string },
): Promise<RunFacts | undefined> {
  try {
    const parsed = await readParsedReport(runner, path, viaJest)
    if (parsed?.provino !== undefined) return factsOfRun(parsed.provino)
    if (parsed?.jest === undefined) return undefined
    return factsOfRun(
      convertJest(parsed.jest, {
        rootDir: await realpath(jest.rootDir),
        suite: jest.suite,
        runnerVersion: jest.version,
        env: readRunEnvironment({ jest: jest.version }),
      }),
    )
  } catch (error) {
    if (error instanceof HarnessError) return undefined
    throw error
  }
}

/**
 * The `profile` command: runs a suite (or this repository's own test run, `--self`) under
 * `node --cpu-prof`, which profiles the coordinator and every forked worker, and writes
 * `summary.json` and `summary.txt` beside the `.cpuprofile` files. It adds nothing to a worker or
 * the coordinator: it reads the run's own report, the process's wall time and V8's timestamps.
 * Everything that can fail without running anything (the plan, the output directory) happens
 * first. Returns 0 when the run passed and a summary was written, 1 when the run failed (the
 * summary is still written, naming the failure). A run that wrote no profile, or no worker
 * profile, throws `BENCH_PROFILE_INVALID` and writes no summary.
 * @public
 */
export async function profileCommand(
  command: ProfileCommand & { readonly target: OwnTarget },
  io: CliIo,
  deps: ProfileDeps = {},
): Promise<number> {
  const paths = deps.paths ?? DEFAULT_PATHS
  const { target } = command
  const self = target.kind === 'self'
  const now = deps.now?.()
  const ref = readRunRef({ cwd: paths.repoRoot, ...(now === undefined ? {} : { now }) })
  const runner: ProfileRunner = target.kind === 'self' ? 'provino' : target.runner
  const name = target.kind === 'self' ? 'self' : target.suite.name

  let bin: string
  let roots: PhaseRoots | undefined
  let launch: Launch
  let warmup: Launch | undefined
  let caches: readonly { readonly path: string }[] = []
  let versionOf = ''
  // The name's bin is the summary's: `n/a` for Jest (no `/` in a directory name).
  const binName = self ? 'self' : runner === 'jest' ? 'n-a' : target.bin
  const isolation = target.kind === 'suite' ? target.isolation : undefined
  const tier = isolation === undefined ? '' : `-${isolation}`
  const outDir = resolve(
    command.out ??
      join(
        paths.resultsDir,
        'profiles',
        `${stampOf(ref)}-${name}-${runner}${tier}-${binName}-${ref.sha.slice(0, 7)}`,
      ),
  )
  const reportPath = join(outDir, 'report.json')
  const cpuDir = join(outDir, 'cpu')

  if (target.kind === 'self') {
    const { cli, args } = selfCommand(paths.repoRoot)
    if (!existsSync(cli)) {
      throw new BenchError(
        'BENCH_RUNNER_NOT_FOUND',
        `${cli} does not exist; run pnpm install and pnpm build first (profile --self)`,
      )
    }
    bin = 'self'
    roots = { kind: 'self', root: realpathSync(dirname(cli)) }
    launch = {
      argv: [process.execPath, cli, ...args, ...reportArgs('provino', reportPath)],
      cwd: paths.repoRoot,
      env: {},
    }
  } else {
    const plan = (file: string) => profiledPlan(target, paths, file)
    const planned = plan(reportPath)
    bin = runner === 'jest' ? 'n/a' : planned.bin
    if (runner !== 'jest') {
      const where = planned.bin === 'built' ? 'packages/provino/dist' : 'packages'
      roots = {
        kind: planned.bin === 'built' ? 'built' : 'source',
        root: realpathSync(join(paths.repoRoot, where)),
      }
    }
    launch = { argv: planned.argv, cwd: planned.cwd, env: planned.env }
    caches = planned.caches
    versionOf = planned.version
    if (target.cache === 'cold') {
      for (const { path } of caches) {
        const problem = cacheDirProblem(path, { cwd: planned.cwd })
        if (problem !== undefined) {
          throw new BenchError('BENCH_CACHE_CLEAR_FAILED', `cache dir ${path} ${problem}`)
        }
      }
    }
    if (target.cache === 'warm') {
      const warm = plan(join(outDir, 'warmup-report.json'))
      warmup = { argv: warm.argv, cwd: warm.cwd, env: warm.env }
    }
  }

  await prepareOutput(outDir, 'directory')
  await mkdir(cpuDir, { recursive: true })
  const notes: string[] = []
  if (isolation !== undefined) notes.push(`isolation ${isolation} (--isolation)`)
  // The region map is read once, from the build the run uses, and saved with the summary: the
  // digest below and a later summary of this profile place frames by the same map.
  if (roots !== undefined && roots.kind !== 'source') {
    const regions = await readRegions(roots.root)
    roots = { ...roots, regions }
    notes.push(...regionNotes(regions))
  }
  if (target.kind === 'suite' && runner === 'jest' && target.maxWorkers === undefined) {
    notes.push(
      'jest ran in band (--runInBand): its forked workers can hang under --cpu-prof; pass --maxWorkers to profile them',
    )
  }
  if (target.kind === 'suite') {
    io.err(describeWrite(target.suite, await writeSuite(target.suite, paths.suitesRoot)))
    if (target.cache === 'cold') {
      for (const { path } of caches) await clearCache(path)
    }
  }
  if (warmup !== undefined) {
    const warm = await runPlanned(warmup, command.timeoutMs)
    await rm(join(outDir, 'warmup-report.json'), { force: true })
    if (warm.exitCode !== 0)
      notes.push(`the unprofiled warm-up run exited ${exitCodeOf(warm.exitCode, warm.signal)}`)
  }

  const run = await runPlanned(profiled(launch, cpuDir, command.intervalUs), command.timeoutMs)
  const exitCode = run.timedOut ? TIMEOUT_EXIT_CODE : exitCodeOf(run.exitCode, run.signal)
  const [digests, facts] = await Promise.all([
    digestProfiles(cpuDir, roots, paths.repoRoot, runner === 'jest' ? 'jest' : undefined),
    readFacts(runner, reportPath, target.kind === 'suite' && runsViaJest(target), {
      rootDir: launch.cwd,
      suite: name,
      version: versionOf,
    }),
  ])
  if (digests.length === 0) {
    if (run.timedOut) {
      throw new BenchError(
        'BENCH_PROFILE_INVALID',
        `the run timed out after ${command.timeoutMs} ms, so no profile was flushed in ${cpuDir}. Output tail:\n${run.output}`,
      )
    }
    throw new BenchError(
      'BENCH_PROFILE_INVALID',
      `the run wrote no .cpuprofile in ${cpuDir}: --cpu-prof was not applied (exit ${exitCode}). Output tail:\n${run.output}`,
    )
  }
  const problems: string[] = []
  if (run.timedOut) problems.push('timed out and was killed')
  else if (exitCode !== 0) problems.push(`exited ${exitCode}`)
  if (facts === undefined) problems.push('wrote no readable report')
  else if (!facts.success) problems.push('reported failure')
  const meta: ProfileMeta = {
    environment: readRunEnvironment({}),
    ref,
    target: name,
    runner: self ? 'provino (self)' : runner,
    bin,
    cache: self || runner === 'jest' ? 'n/a' : target.kind === 'suite' ? target.cache : 'n/a',
    pool: target.kind === 'suite' ? profiledPool(target) : 'config',
    intervalUs: command.intervalUs,
    roots,
    repoRoot: paths.repoRoot,
    failure: problems.length === 0 ? undefined : problems.join('; '),
    notes,
  }
  const summary = mergeDigests(digests, facts, run.wallMs, meta)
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
