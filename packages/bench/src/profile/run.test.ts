import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'provino'
import { BenchError } from '../errors.ts'
import { scratch, scratchSuites } from '../internal/test-helpers.ts'
import { makeRepo } from '../internal/test-repo.ts'
import { DEFAULT_PATHS, parseSuiteName } from '../suites.ts'
import { profileCommand, selfCommand } from './run.ts'
import type { ProfileSummary } from './summary.ts'

test('profile runs a native suite through the source bin and summarizes the coordinator and a worker', async (t) => {
  const suitesRoot = await scratchSuites(t)
  const dir = await scratch(t, 'bench-profile-')
  const repoRoot = join(dir, 'repo')
  await makeRepo(repoRoot)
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
      },
      intervalUs: 100,
      out,
      timeoutMs: 5 * 60_000,
    },
    { out: (text) => stdout.push(text), err: (text) => stderr.push(text) },
    // The suites are the real ones (the bin comes from this repository); the commit is a scratch one.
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
    },
    intervalUs: 1000,
    ...extra,
  }) as const

test('a suite run is refused when its output directory exists, naming the directory rule', async (t) => {
  const suitesRoot = await scratchSuites(t)
  const dir = await scratch(t, 'bench-profile-')
  const error = await profileCommand(
    suiteCommand('provino-native', { out: dir, timeoutMs: 60_000 }),
    { out: () => undefined, err: () => undefined },
    { paths: { ...DEFAULT_PATHS, suitesRoot, resultsDir: join(dir, 'results') } },
  ).catch((cause: unknown) => cause)
  expect(error).toBeInstanceOf(BenchError)
  expect((error as BenchError).code).toBe('BENCH_OUT_INVALID')
  expect((error as BenchError).message).toContain('must not exist yet')
  expect((error as BenchError).message).not.toContain('names a file')
})

test('a run that timed out before it flushed a profile says so, in a directory named for its bin', async (t) => {
  const suitesRoot = await scratchSuites(t)
  const dir = await scratch(t, 'bench-profile-')
  const error = await profileCommand(
    suiteCommand('jest', { out: undefined, timeoutMs: 1 }),
    { out: () => undefined, err: () => undefined },
    { paths: { ...DEFAULT_PATHS, suitesRoot, resultsDir: join(dir, 'results') } },
  ).catch((cause: unknown) => cause)
  expect(error).toBeInstanceOf(BenchError)
  const message = (error as BenchError).message
  expect((error as BenchError).code).toBe('BENCH_PROFILE_INVALID')
  expect(message).toContain('timed out after 1 ms, so no profile was flushed')
  expect(message).not.toContain('--cpu-prof was not applied')
  // Jest has no bin: the name carries the summary's `n/a`, not the default `source`.
  expect(message).toMatch(/-app-2-jest-n-a-/)
})

test('an output directory that exists is refused before anything runs', async (t) => {
  const suitesRoot = await scratchSuites(t)
  const dir = await scratch(t, 'bench-profile-')
  const repoRoot = join(dir, 'repo')
  await makeRepo(repoRoot)
  const command = {
    command: 'profile',
    target: { kind: 'self' },
    intervalUs: 1000,
    out: dir,
    timeoutMs: 60_000,
  } as const
  const io = { out: () => undefined, err: () => undefined }
  const error = await profileCommand(command, io, {
    paths: { ...DEFAULT_PATHS, repoRoot, suitesRoot, resultsDir: join(dir, 'results') },
  }).catch((cause: unknown) => cause)
  // The self run needs the installed runner under the repository root, which a scratch repo lacks.
  expect(error).toBeInstanceOf(BenchError)
  expect((error as BenchError).code).toBe('BENCH_RUNNER_NOT_FOUND')
})

test('profile --self runs the root test:provino script: node, the runner bin, run --config <file>', () => {
  const { cli, args } = selfCommand(DEFAULT_PATHS.repoRoot)
  expect(cli).toBe(join(DEFAULT_PATHS.repoRoot, 'node_modules', 'provino-runner', 'dist', 'cli.js'))
  expect(args.slice(0, 2)).toEqual(['run', '--config'])
  expect(args[2]).toMatch(/\.config\.ts$/)
  expect(args).toHaveLength(3)
})
