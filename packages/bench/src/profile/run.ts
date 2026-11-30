import { constants, existsSync, realpathSync } from 'node:fs'
import { access, lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { parseJestJson, parseNormalizedRun, readRunEnvironment, runProcess } from '@provino/harness'
import type { CliCommand } from '../cli-args.ts'
import { readRunRef } from '../environment.ts'
import { BenchError } from '../errors.ts'
import { exitCodeOf, TIMEOUT_EXIT_CODE } from '../exec.ts'
import { errorMessage, hasCode } from '../internal/guards.ts'
import { cacheDirProblem } from '../run-bench.ts'
import { type BenchPaths, DEFAULT_PATHS, planRunner, writeSuite } from '../suites.ts'
import { type CpuProfile, parseCpuProfile } from './cpuprofile.ts'
import type { PhaseRoots } from './phases.ts'
import {
  factsOfRun,
  formatProfileSummary,
  type ProfileMeta,
  type ProfileRunner,
  type RunFacts,
  summarizeProfiles,
} from './summary.ts'

/**
 * Where `profile` prints, as the CLI's own io does.
 * @public
 */
export interface ProfileIo {
  out(text: string): void
  err(text: string): void
}

/**
 * Test seams: where the repository, the generated suites and the results live.
 * @public
 */
export interface ProfileDeps {
  readonly paths?: BenchPaths
  readonly now?: () => Date
}

const TAIL_CHARS = 6000
const SELF_CONFIG = 'tooling/provino/all.config.ts'
const SELF_BIN = join('node_modules', 'provino-runner', 'dist', 'cli.js')

// A profile's output is a new directory: nothing exists at `dir` (a previous profile is never
// overwritten) and its parent can be made and written. Unlike a record file's check, `dir` is a
// directory by design.
async function prepareProfileDir(dir: string): Promise<void> {
  const invalid = (message: string, cause?: unknown): BenchError =>
    new BenchError(
      'BENCH_OUT_INVALID',
      `${dir} ${message}`,
      cause === undefined ? undefined : { cause },
    )
  try {
    await lstat(dir)
    throw invalid('already exists; --out names a directory that must not exist yet')
  } catch (cause) {
    if (cause instanceof BenchError) throw cause
    if (!hasCode(cause, 'ENOENT')) throw invalid(`cannot be checked: ${errorMessage(cause)}`, cause)
  }
  try {
    await mkdir(dirname(dir), { recursive: true })
    await access(dirname(dir), constants.W_OK)
  } catch (cause) {
    throw invalid(`cannot be written: ${errorMessage(cause)}`, cause)
  }
}

type ProfileCommand = Extract<CliCommand, { readonly command: 'profile' }>

// The report flags the check asks for, without `--no-cache`: a profile keeps the results cache.
function reportArgs(runner: ProfileRunner, file: string): readonly string[] {
  return runner === 'jest'
    ? ['--json', `--outputFile=${file}`]
    : ['--reporter', 'default', '--reporter', 'normalized-json', '--outputFile', file]
}

function runnerArgs(
  command: Extract<ProfileCommand['target'], { kind: 'suite' }>,
): readonly string[] {
  const { runner, pool, maxWorkers } = command
  if (runner === 'jest') return maxWorkers === undefined ? [] : [`--maxWorkers=${maxWorkers}`]
  return [
    ...(pool === undefined ? [] : ['--pool', pool]),
    ...(maxWorkers === undefined ? [] : ['--maxWorkers', String(maxWorkers)]),
  ]
}

interface Launch {
  readonly argv: readonly string[]
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
}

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

async function launched(launch: Launch, timeoutMs: number) {
  const [command, ...args] = launch.argv
  if (command === undefined) throw new BenchError('BENCH_EXEC_FAILED', 'empty command')
  try {
    return await runProcess(command, args, {
      cwd: launch.cwd,
      env: { ...process.env, ...launch.env },
      timeoutMs,
      tailChars: TAIL_CHARS,
    })
  } catch (cause) {
    throw new BenchError('BENCH_EXEC_FAILED', `could not run ${command}`, { cause })
  }
}

async function readProfiles(cpuDir: string): Promise<readonly CpuProfile[]> {
  const names = (await readdir(cpuDir)).filter((name) => name.endsWith('.cpuprofile')).sort()
  return await Promise.all(
    names.map(async (name) => parseCpuProfile(await readFile(join(cpuDir, name), 'utf8'), name)),
  )
}

async function readFacts(runner: ProfileRunner, path: string): Promise<RunFacts | undefined> {
  try {
    const text = await readFile(path, 'utf8')
    if (runner !== 'jest') return factsOfRun(parseNormalizedRun(text, path))
    const jest = parseJestJson(text, path)
    const testsByStatus: Record<string, number> = {}
    for (const file of jest.testResults) {
      for (const test of file.assertionResults) {
        testsByStatus[test.status] = (testsByStatus[test.status] ?? 0) + 1
      }
    }
    return {
      files: jest.testResults.map((file) => ({ file: file.name, status: file.status })),
      testsByStatus,
      success: jest.success,
    }
  } catch (error) {
    if (hasCode(error, 'ENOENT') || hasCode(error, 'HARNESS_RESULT_INVALID')) return undefined
    throw error
  }
}

function stamp(ref: { readonly date: string }): string {
  return `${ref.date.slice(0, 19).replaceAll(':', '-')}Z`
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
  command: ProfileCommand,
  io: ProfileIo,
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
  // The name's bin is the summary's: `n/a` for Jest (no `/` in a directory name).
  const binName = self ? 'self' : runner === 'jest' ? 'n-a' : target.bin
  const outDir = resolve(
    command.out ??
      join(
        paths.resultsDir,
        'profiles',
        `${stamp(ref)}-${name}-${self ? 'self' : runner}-${binName}-${ref.sha.slice(0, 7)}`,
      ),
  )
  const reportPath = join(outDir, 'report.json')
  const cpuDir = join(outDir, 'cpu')

  if (target.kind === 'self') {
    const cli = join(paths.repoRoot, SELF_BIN)
    if (!existsSync(cli)) {
      throw new BenchError(
        'BENCH_RUNNER_NOT_FOUND',
        `${cli} does not exist; run pnpm install and pnpm build first (profile --self)`,
      )
    }
    bin = 'self'
    roots = {
      kind: 'self',
      root: join(realpathSync(join(paths.repoRoot, 'node_modules', 'provino-runner')), 'dist'),
    }
    launch = {
      argv: [
        process.execPath,
        cli,
        'run',
        '--config',
        SELF_CONFIG,
        ...reportArgs('provino', reportPath),
      ],
      cwd: paths.repoRoot,
      env: {},
    }
  } else {
    const plan = (file: string) =>
      planRunner(target.suite, runner, {
        paths,
        bin: target.bin,
        extraArgs: [...reportArgs(runner, file), ...runnerArgs(target)],
      })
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

  await prepareProfileDir(outDir)
  await mkdir(outDir)
  await mkdir(cpuDir)
  const notes: string[] = []
  if (target.kind === 'suite') {
    const written = await writeSuite(target.suite, paths.suitesRoot)
    io.err(
      `${target.suite.name}: ${written.written} files written, ${written.unchanged} unchanged, ${written.removed} removed in ${written.dir}`,
    )
    if (target.cache === 'cold') {
      for (const { path } of caches) await rm(path, { recursive: true, force: true })
    }
  }
  if (warmup !== undefined) {
    const warm = await launched(warmup, command.timeoutMs)
    await rm(join(outDir, 'warmup-report.json'), { force: true })
    if (warm.exitCode !== 0)
      notes.push(`the unprofiled warm-up run exited ${exitCodeOf(warm.exitCode, warm.signal)}`)
  }

  const run = await launched(profiled(launch, cpuDir, command.intervalUs), command.timeoutMs)
  const exitCode = run.timedOut ? TIMEOUT_EXIT_CODE : exitCodeOf(run.exitCode, run.signal)
  const profiles = await readProfiles(cpuDir)
  if (profiles.length === 0) {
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
  const facts = await readFacts(runner, reportPath)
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
    pool: target.kind === 'suite' ? (target.pool ?? 'runner default') : 'config',
    intervalUs: command.intervalUs,
    roots,
    repoRoot: paths.repoRoot,
    failure: problems.length === 0 ? undefined : problems.join('; '),
    notes,
  }
  const summary = summarizeProfiles(profiles, facts, run.wallMs, meta)
  if (
    roots !== undefined &&
    !summary.processes.some((p) => p.role === 'worker' || p.role === 'inline')
  ) {
    throw new BenchError(
      'BENCH_PROFILE_INVALID',
      `the run wrote no worker profile (${profiles.length} profile files): the workers did not take --cpu-prof from the coordinator's execArgv, or no file ran`,
    )
  }
  const lines = formatProfileSummary(summary)
  try {
    await writeFile(join(outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`)
    await writeFile(join(outDir, 'summary.txt'), `${lines.join('\n')}\n`)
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
