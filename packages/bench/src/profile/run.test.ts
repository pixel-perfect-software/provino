import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'provino'
import { BenchError } from '../errors.ts'
import { scratch, scratchSuites } from '../internal/test-helpers.ts'
import { makeRepo } from '../internal/test-repo.ts'
import { type BenchPaths, DEFAULT_PATHS, parseSuiteName } from '../suites.ts'
import { profileCommand, profiledArgs, profiledPlan, profiledPool, selfCommand } from './run.ts'
import type { ProfileSummary } from './summary.ts'

test('profile runs a native suite through the source bin and summarizes the coordinator and a worker', async (t) => {
  const suitesRoot = await scratchSuites(t)
  const dir = await scratch(t, 'bench-profile-')
  const out = join(dir, 'profile')
  const stdout: string[] = []
  const stderr: string[] = []
  const code = await profileCommand(
    {
      command: 'profile',
      target: {
        kind: 'suite',
        suite: parseSuiteName('app-2'),
        runner: 'provino-native',
        bin: 'source',
        cache: 'cold',
        pool: undefined,
        maxWorkers: 1,
        isolation: undefined,
      },
      intervalUs: 100,
      out,
      timeoutMs: 5 * 60_000,
    },
    { out: (text) => stdout.push(text), err: (text) => stderr.push(text) },
    // The bin and the commit are this repository's own; only the suites and results are scratch.
    { paths: { ...DEFAULT_PATHS, suitesRoot, resultsDir: join(dir, 'results') } },
  )
  expect(code, stderr.join('\n')).toBe(0)
  expect(stdout.at(-1)).toBe(`wrote ${out}`)
  expect(stdout[0]).toMatch(/^profiled run: the profiler slows it/)

  const written = await readdir(out)
  expect(written.toSorted()).toEqual(['cpu', 'report.json', 'summary.json', 'summary.txt'])
  const profiles = (await readdir(join(out, 'cpu'))).filter((name) => name.endsWith('.cpuprofile'))
  expect(profiles.length).toBeGreaterThanOrEqual(2)

  const summary = JSON.parse(await readFile(join(out, 'summary.json'), 'utf8')) as ProfileSummary
  expect(summary.failure).toBeUndefined()
  expect(summary.label).toBe('local')
  expect(summary.processes.filter((entry) => entry.role === 'coordinator')).toHaveLength(1)
  expect(summary.workers).toBeGreaterThanOrEqual(1)
  expect(summary.files).toEqual({ passed: 2 })
  expect(summary.tests).toEqual({ passed: 16 })
  const total = (phase: string): number =>
    summary.workerPhases.find((row) => row.phase === phase)?.totalMs ?? 0
  expect(total('worker-start')).toBeGreaterThan(0)
  expect(total('test-bodies')).toBeGreaterThan(0)
  // A sanity bound on the rules, not a performance bar: most of the samples find a phase.
  const cpu = summary.workerPhases
    .filter((row) => row.phase !== 'idle')
    .reduce((sum, row) => sum + row.totalMs, 0)
  expect(total('unattributed') / cpu).toBeLessThan(0.5)
  expect(await readFile(join(out, 'summary.txt'), 'utf8')).toBe(
    `${stdout.slice(0, -1).join('\n')}\n`,
  )
})

const suiteCommand = (
  runner: 'jest' | 'provino-native',
  extra: { out: string | undefined; timeoutMs: number },
) =>
  ({
    command: 'profile',
    target: {
      kind: 'suite',
      suite: parseSuiteName('app-2'),
      runner,
      bin: 'source',
      cache: 'cold',
      pool: undefined,
      maxWorkers: 1,
      isolation: undefined,
    },
    intervalUs: 1000,
    ...extra,
  }) as const

type ProfileCommand = Parameters<typeof profileCommand>[0]

// What a profile run refuses with: its `BenchError`, with no output printed.
async function refusal(command: ProfileCommand, paths: BenchPaths): Promise<BenchError> {
  const error = await profileCommand(
    command,
    { out: () => undefined, err: () => undefined },
    { paths },
  ).catch((cause: unknown) => cause)
  expect(error).toBeInstanceOf(BenchError)
  return error as BenchError
}

test('a suite run is refused when its output directory exists, naming the directory rule', async (t) => {
  const suitesRoot = await scratchSuites(t)
  const dir = await scratch(t, 'bench-profile-')
  const error = await refusal(suiteCommand('provino-native', { out: dir, timeoutMs: 60_000 }), {
    ...DEFAULT_PATHS,
    suitesRoot,
    resultsDir: join(dir, 'results'),
  })
  expect(error.code).toBe('BENCH_OUT_INVALID')
  expect(error.message).toContain('must not exist yet')
  expect(error.message).not.toContain('names a file')
})

test('a run that timed out before it flushed a profile says so, in a directory named for its bin', async (t) => {
  const suitesRoot = await scratchSuites(t)
  const dir = await scratch(t, 'bench-profile-')
  const error = await refusal(suiteCommand('jest', { out: undefined, timeoutMs: 1 }), {
    ...DEFAULT_PATHS,
    suitesRoot,
    resultsDir: join(dir, 'results'),
  })
  expect(error.code).toBe('BENCH_PROFILE_INVALID')
  expect(error.message).toContain('timed out after 1 ms, so no profile was flushed')
  expect(error.message).not.toContain('--cpu-prof was not applied')
  // Jest has no bin: the name carries the summary's `n/a`, not the default `source`.
  expect(error.message).toMatch(/-app-2-jest-n-a-/)
})

test('profile --self in a repository without the runner is BENCH_RUNNER_NOT_FOUND, before anything runs', async (t) => {
  const suitesRoot = await scratchSuites(t)
  const dir = await scratch(t, 'bench-profile-')
  const repoRoot = join(dir, 'repo')
  await makeRepo(repoRoot)
  const error = await refusal(
    {
      command: 'profile',
      target: { kind: 'self' },
      intervalUs: 1000,
      out: join(dir, 'out'),
      timeoutMs: 60_000,
    },
    { ...DEFAULT_PATHS, repoRoot, suitesRoot, resultsDir: join(dir, 'results') },
  )
  // A scratch repository has no package.json with the test:provino script, so no runner to profile.
  expect(error.code).toBe('BENCH_RUNNER_NOT_FOUND')
})

test('profile --self runs the root test:provino script: node, the runner bin, run --config <file>', () => {
  const { cli, args } = selfCommand(DEFAULT_PATHS.repoRoot)
  expect(cli).toBe(join(DEFAULT_PATHS.repoRoot, 'node_modules', 'provino-runner', 'dist', 'cli.js'))
  expect(args.slice(0, 2)).toEqual(['run', '--config'])
  expect(args[2]).toMatch(/\.config\.ts$/)
  expect(args).toHaveLength(3)
})

test('Jest is profiled in band unless --maxWorkers asks for workers; Provino keeps its pool flags', () => {
  const suite = parseSuiteName('app-2')
  const target = (runner: 'jest' | 'provino-native', maxWorkers: number | undefined) =>
    ({
      kind: 'suite',
      suite,
      runner,
      bin: 'source',
      cache: 'warm',
      pool: 'threads',
      maxWorkers,
      isolation: undefined,
    }) as const
  // V8's CPU sampler deadlocks some of Jest's forked workers when --cpu-prof reaches them, so a
  // default profile of Jest keeps no worker processes.
  expect(profiledArgs(target('jest', undefined))).toEqual(['--runInBand'])
  expect(profiledArgs(target('jest', 4))).toEqual(['--maxWorkers=4'])
  expect(profiledArgs(target('provino-native', undefined))).toEqual(['--pool', 'threads'])
  expect(profiledArgs(target('provino-native', 2))).toEqual([
    '--pool',
    'threads',
    '--maxWorkers',
    '2',
  ])
  // The summary's header line says so, so the shares aren't read as a coordinator/worker split.
  expect(profiledPool(target('jest', undefined))).toBe('in band (1 process)')
  expect(profiledPool(target('jest', 4))).toBe('threads')
  expect(profiledPool(target('provino-native', undefined))).toBe('threads')
})

test('--isolation picks the tier config the profiled run uses; without it the suite default runs', () => {
  const target = (isolation: 'realm' | 'none' | undefined) =>
    ({
      kind: 'suite',
      suite: parseSuiteName('app-2'),
      runner: 'provino',
      bin: 'source',
      cache: 'warm',
      pool: undefined,
      maxWorkers: undefined,
      isolation,
    }) as const
  const configOf = (isolation: 'realm' | 'none' | undefined) => {
    const { argv } = profiledPlan(target(isolation), DEFAULT_PATHS, 'report.json')
    return argv[argv.indexOf('--config') + 1]
  }
  expect(configOf('realm')).toBe('provino.realm.config.mjs')
  expect(configOf('none')).toBe('provino.none.config.mjs')
  expect(configOf(undefined)).toBe('provino.config.mjs')
})
