import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ProcessResult } from '@provino/harness'
import { describe, expect, test } from 'provino'
import { parseCli } from '../cli-args.ts'
import { runCli } from '../commands.ts'
import { BenchError } from '../errors.ts'
import { checkAddedFlags } from '../held-flags.ts'
import {
  FAKE_CANDIDATE,
  type FakeCorpus,
  fakeCommand,
  fakeCorpusHost,
  fakeTree,
} from '../internal/fake-corpus.ts'
import { scratch } from '../internal/test-helpers.ts'
import { makeRepo } from '../internal/test-repo.ts'
import { type CorpusProfileDeps, corpusWorkers, profileCorpusCommand } from './corpus.ts'
import type { ProfileSummary } from './summary.ts'
import { fakeProfileText, type Spec } from './test-support.ts'

type Command = Parameters<typeof profileCorpusCommand>[0]

const command = (
  runner: 'provino' | 'jest',
  out: string,
  overrides: Partial<Command['target']> = {},
): Command => ({
  command: 'profile',
  target: {
    kind: 'corpus',
    repo: 'mobx',
    runner,
    cache: 'warm',
    maxWorkers: undefined,
    ...overrides,
  },
  intervalUs: 1000,
  out,
  timeoutMs: 60_000,
})

/** A Jest `--json` report of one file, as both runners write it: its test passed, or failed. */
function jestReport(cwd: string, exitCode = 0): string {
  const failed = exitCode !== 0
  return JSON.stringify({
    startTime: 0,
    success: !failed,
    numTotalTests: 1,
    numPassedTests: failed ? 0 : 1,
    numFailedTests: failed ? 1 : 0,
    numPendingTests: 0,
    numTodoTests: 0,
    numTotalTestSuites: 1,
    numPassedTestSuites: 1,
    numFailedTestSuites: 0,
    numPendingTestSuites: 0,
    numRuntimeErrorTestSuites: 0,
    wasInterrupted: false,
    snapshot: {},
    testResults: [
      {
        name: join(cwd, 'a.test.js'),
        status: failed ? 'failed' : 'passed',
        message: '',
        startTime: 0,
        endTime: 5,
        assertionResults: [
          {
            ancestorTitles: [],
            title: 't',
            fullName: 't',
            status: failed ? 'failed' : 'passed',
            failureMessages: failed ? ['Error: the declared failure'] : [],
            duration: 1,
          },
        ],
      },
    ],
  })
}

/** What a profiled run left: `--cpu-prof-dir` and `--outputFile` read from its argv. */
function flagValue(argv: readonly string[], flag: string): string | undefined {
  return argv.find((arg) => arg.startsWith(`${flag}=`))?.slice(flag.length + 1)
}

async function setUp(
  t: Parameters<typeof scratch>[0],
  options: {
    /** The profiles the profiled run writes, given the dist and the tree. */
    readonly profiles?: (dist: string, tree: string) => readonly string[]
    readonly onRun?: (argv: readonly string[]) => void
    /** The profiled run's exit code and output. Default 0 and none. */
    readonly result?: { readonly exitCode: number; readonly output: string }
    /** The stored candidate run the R6 read keeps: its exit code and test counts. */
    readonly stored?: {
      readonly exitCode: number | null
      readonly tests: { readonly total: number; readonly failed: number }
    }
    /** The R6 read throws. */
    readonly readFails?: boolean
  } = {},
) {
  const dir = await scratch(t, 'corpus-profile-')
  const repoRoot = join(dir, 'repo')
  await makeRepo(repoRoot)
  const candidateDir = join(dir, '_provino', 'k1')
  const distDir = join(candidateDir, 'node_modules', 'provino', 'dist')
  await mkdir(distDir, { recursive: true })
  await writeFile(join(distDir, 'cli.js'), '')
  // The bundle keeps the link walk's name and nothing of the other loading rows' rules.
  await writeFile(
    join(distDir, 'loading.js'),
    '// ../loader/src/internal/registry.ts\nfunction linkAsync() {}\n',
  )
  await writeFile(join(distDir, 'shared.js'), '// ../core/src/index.ts\n')
  const dist = await realpath(distDir)
  const { cwd, jestCache, runDir } = fakeTree(dir, 'mobx')
  await mkdir(cwd, { recursive: true })
  const { stored } = options
  const corpus: FakeCorpus = fakeCorpusHost(dir, {
    candidate: async () => ({ ...FAKE_CANDIDATE, dir: candidateDir }),
    ...(stored === undefined
      ? {}
      : { candidateExit: () => stored.exitCode, candidateTests: () => stored.tests }),
    ...(options.readFails === true
      ? {
          read: async () => {
            throw new Error('no reference run 1')
          },
        }
      : {}),
  })
  const runs: { argv: readonly string[]; envOnly: boolean | undefined; cwd: string }[] = []
  const run: NonNullable<CorpusProfileDeps['run']> = async (request) => {
    runs.push({ argv: request.argv, envOnly: request.envOnly, cwd: request.cwd })
    request.onGroup?.(2000 + runs.length)
    options.onRun?.(request.argv)
    const cpuDir = flagValue(request.argv, '--cpu-prof-dir')
    const report = flagValue(request.argv, '--outputFile')
    // A warm-up runs under the same Node flags and writes profiles too; only the profiled run
    // writes a report.
    if (cpuDir !== undefined) {
      const texts = options.profiles?.(dist, await realpath(cwd)) ?? []
      for (const [index, text] of texts.entries()) {
        await writeFile(join(cpuDir, `CPU.${runs.length}.${index}.cpuprofile`), text)
      }
    }
    const profiledRun = report !== undefined
    if (report !== undefined) {
      await writeFile(report, jestReport(cwd, (profiledRun ? options.result?.exitCode : 0) ?? 0))
    }
    await mkdir(jestCache, { recursive: true })
    const result: ProcessResult = {
      exitCode: (profiledRun ? options.result?.exitCode : 0) ?? 0,
      signal: null,
      timedOut: false,
      output: (profiledRun ? options.result?.output : '') ?? '',
      wallMs: 50,
    } as ProcessResult
    return result
  }
  const stdout: string[] = []
  const stderr: string[] = []
  const io = { out: (text: string) => stdout.push(text), err: (text: string) => stderr.push(text) }
  const deps: CorpusProfileDeps = {
    paths: { repoRoot, suitesRoot: join(dir, 'suites'), resultsDir: join(dir, 'results') },
    corpus,
    run,
  }
  return { dir, cwd, jestCache, runDir, dist, corpus, runs, stdout, stderr, io, deps }
}

// A frame in the packed dist, and one in the held tree.
function specsFor(
  dist: string,
  tree: string,
): { at: (fn: string, file: string) => Spec; inTree: (fn: string, file: string) => Spec } {
  return {
    at: (fn, file) => [fn, `${dist.slice(1)}/${file}`],
    inTree: (fn, file) => [fn, `${tree.slice(1)}/${file}`],
  }
}

// Provino's coordinator and one worker, in the packed dist: the worker's file run evaluates the
// tree's `react` through the loader, links, and runs a test body.
function provinoProfiles(dist: string, tree: string): readonly string[] {
  const { at, inTree } = specsFor(dist, tree)
  const coordinator = fakeProfileText({
    source: 'c',
    root: '',
    start: 0,
    end: 10_000,
    paths: [[at('main', 'cli.js'), at('runProject', 'cli.js')]],
    samples: [[0, 1000]],
  })
  const boot = at('', 'worker/bootstrap.js')
  const runFile = at('runFile', 'worker/main.js')
  const worker = fakeProfileText({
    source: 'w',
    root: '',
    start: 1000,
    end: 5000,
    paths: [
      [boot, runFile, at('run', 'loading.js'), inTree('', 'node_modules/react/index.js')],
      [boot, runFile, at('linkAsync', 'loading.js')],
      [boot, runFile, at('provinoUserCall', 'shared.js'), inTree('body', 'a.test.js')],
    ],
    samples: [
      [0, 1000],
      [0, 1000],
      [1, 1000],
      [2, 1000],
    ],
  })
  return [coordinator, worker]
}

// `provino jest --maxWorkers 1` in the packed dist: the files run in band, in the bin's own process.
// Its inline pool imports `worker/main.js` itself, so the one profile has no `worker/bootstrap.js`.
function provinoInBandProfiles(dist: string, tree: string): readonly string[] {
  const { at, inTree } = specsFor(dist, tree)
  const main = at('main', 'cli.js')
  const runFile = at('runFile', 'worker/main.js')
  return [
    fakeProfileText({
      source: 'p',
      root: '',
      start: 0,
      end: 6000,
      paths: [
        [main, at('runProject', 'coordinator.js')],
        [at('startWorker', 'worker/main.js')],
        [runFile, at('run', 'loading.js'), inTree('', 'node_modules/react/index.js')],
        [runFile, at('provinoUserCall', 'shared.js'), inTree('body', 'a.test.js')],
      ],
      samples: [
        [0, 1000],
        [1, 1000],
        [2, 1000],
        [2, 1000],
        [3, 1000],
      ],
    }),
  ]
}

// Jest in band: jest-runtime evaluates mobx; jest-circus runs a test body.
function jestProfiles(_dist: string, tree: string): readonly string[] {
  const { inTree } = specsFor(_dist, tree)
  return [
    fakeProfileText({
      source: 'j',
      root: '',
      start: 0,
      end: 4000,
      paths: [
        [
          inTree('requireModuleOrMock', 'node_modules/jest-runtime/build/index.js'),
          ['runInContext', ''],
          inTree('', 'node_modules/mobx/dist/mobx.js'),
        ],
        [
          inTree('callAsyncCircusFn', 'node_modules/jest-circus/build/utils.js'),
          inTree('t', 'a.test.js'),
        ],
      ],
      samples: [
        [0, 1000],
        [0, 1000],
        [1, 1000],
      ],
    }),
  ]
}

describe('profile of an R6 corpus subject', () => {
  test('provino: a held tree, the probe first, a warm-up, then one run that writes its profiles inside the run directory and copies them out', async (t) => {
    const bench = await setUp(t, { profiles: provinoProfiles })
    const out = join(bench.dir, 'out')
    const code = await profileCorpusCommand(command('provino', out), bench.io, bench.deps)
    expect(code, bench.stderr.join('\n')).toBe(0)
    // The R6 read before the hold, and no --showConfig: a warm profile clears no cache.
    expect(bench.corpus.events).toEqual([
      'probe',
      'candidate',
      'read mobx',
      'hold mobx',
      'release mobx',
    ])
    expect(bench.stderr[0]).toBe('probe: the sandbox holds')
    // Both runs give Node the same flags before the bin, the profile directory included: the
    // workers' key hashes them, so the warm-up leaves the start costs the profiled run reads.
    expect(bench.runs.length).toBe(2)
    const [warm, profiled] = bench.runs
    const { runDir } = bench
    const bin = join(bench.dir, '_provino', 'k1', 'node_modules/provino/dist/cli.js')
    const nodeArgs = [
      '/node',
      '--cpu-prof',
      `--cpu-prof-dir=${join(runDir, 'profile', 'cpu')}`,
      '--cpu-prof-interval=1000',
    ]
    expect(warm?.argv).toEqual([...nodeArgs, bin, 'jest', '--ci'])
    expect(profiled?.argv).toEqual([
      ...nodeArgs,
      bin,
      'jest',
      '--ci',
      '--json',
      `--outputFile=${join(runDir, 'profile', 'report.json')}`,
    ])
    expect(bench.runs.every((run) => run.envOnly === true && run.cwd === bench.cwd)).toBe(true)
    expect(bench.corpus.groups.get('mobx')).toEqual([2001, 2002])
    // Copied out, and nothing left in the held tree's run directory.
    expect(existsSync(join(runDir, 'profile'))).toBe(false)
    expect((await readdir(out)).toSorted()).toEqual([
      'cpu',
      'regions.json',
      'report.json',
      'summary.json',
      'summary.txt',
    ])
    // Only the profiled run's profiles: the warm-up's were emptied out before it.
    expect((await readdir(join(out, 'cpu'))).toSorted()).toEqual([
      'CPU.2.0.cpuprofile',
      'CPU.2.1.cpuprofile',
    ])
    const summary = JSON.parse(await readFile(join(out, 'summary.json'), 'utf8')) as ProfileSummary
    expect(summary.label).toBe('local')
    expect(summary.target).toBe('mobx')
    expect(summary.bin).toBe('packed')
    expect(summary.pool).toBe('default workers')
    expect(summary.workers).toBe(1)
    expect(summary.files).toEqual({ passed: 1 })
    expect(summary.evaluation?.rule).toBe('runner-phases')
    expect(summary.evaluation?.byPackage).toEqual([{ name: 'react', ms: 2 }])
    expect(summary.workerStructural.map((row) => row.name)).toContain('link')
    expect(summary.notes.some((note) => note.includes('at its default tier (realm)'))).toBe(true)
    // Both runners' evaluation over the same denominator: every process's CPU, the coordinator's
    // too (its one sample lasts to the profile's end).
    expect(summary.evaluation?.cpuMs).toBe(12)
    expect(bench.stdout.at(-1)).toBe(`wrote ${out}`)
  })

  test('jest: no candidate, cold deletes its caches right before the one run, --maxWorkers replaces in band', async (t) => {
    const seen: boolean[] = []
    let cache = ''
    const bench = await setUp(t, {
      profiles: jestProfiles,
      onRun: () => seen.push(existsSync(cache)),
    })
    cache = bench.jestCache
    await mkdir(cache, { recursive: true })
    const out = join(bench.dir, 'out')
    const code = await profileCorpusCommand(
      command('jest', out, { cache: 'cold', maxWorkers: 1 }),
      bench.io,
      bench.deps,
    )
    expect(code, bench.stderr.join('\n')).toBe(0)
    expect(bench.corpus.events).toEqual(['probe', 'hold mobx', 'projects mobx', 'release mobx'])
    expect(bench.runs.length).toBe(1)
    expect(seen).toEqual([false])
    const argv = bench.runs[0]?.argv ?? []
    expect(argv).toContain('--maxWorkers=1')
    expect(argv).not.toContain('--runInBand')
    expect(argv[1]).toBe('--cpu-prof')
    const summary = JSON.parse(await readFile(join(out, 'summary.json'), 'utf8')) as ProfileSummary
    expect(summary.pool).toBe('--maxWorkers=1')
    // The run's facts come from the report, read after the tree is released.
    expect(summary.tests).toEqual({ passed: 1 })
    // The report is read against a tree that no longer exists: the release deleted it.
    expect(existsSync(bench.cwd)).toBe(false)
    expect(summary.evaluation?.rule).toBe('jest-runtime')
    expect(summary.evaluation?.byPackage).toEqual([{ name: 'mobx', ms: 2 }])
    expect(summary.evaluation?.cpuMs).toBe(3)
    expect(summary.workerPhases).toEqual([])
  })

  test('provino with --maxWorkers 1: its one in-band process is read as the worker it also is', async (t) => {
    const bench = await setUp(t, { profiles: provinoInBandProfiles })
    const out = join(bench.dir, 'out')
    const code = await profileCorpusCommand(
      command('provino', out, { maxWorkers: 1 }),
      bench.io,
      bench.deps,
    )
    expect(code, bench.stderr.join('\n')).toBe(0)
    expect(bench.runs[1]?.argv).toContain('--maxWorkers=1')
    const summary = JSON.parse(await readFile(join(out, 'summary.json'), 'utf8')) as ProfileSummary
    expect(summary.pool).toBe('--maxWorkers=1')
    expect(summary.workers).toBe(1)
    expect(summary.processes.map((process) => process.role)).toEqual(['inline'])
    const phases = summary.workerPhases.map((row) => row.phase)
    expect(phases).toContain('module-evaluate')
    expect(phases).toContain('test-bodies')
    expect(summary.coordinatorPhases.map((row) => row.phase)).toEqual(['coordinator'])
    expect(summary.evaluation?.byPackage).toEqual([{ name: 'react', ms: 2 }])
    // The same denominator as a forked run's: every sample of every process, idle left out.
    expect(summary.evaluation?.cpuMs).toBe(5)
  })

  test('provino: a forked run whose workers wrote no profile is still refused', async (t) => {
    const bench = await setUp(t, {
      profiles: (dist, tree) => provinoProfiles(dist, tree).slice(0, 1),
    })
    const out = join(bench.dir, 'out')
    const error = await profileCorpusCommand(command('provino', out), bench.io, bench.deps).catch(
      (cause: unknown) => cause,
    )
    expect(error).toBeInstanceOf(BenchError)
    expect((error as BenchError).message).toMatch(
      /the run wrote no worker profile \(1 profile files\)/,
    )
  })

  test('a run that wrote no profile is refused, and the tree is still released and its profile directory removed', async (t) => {
    const bench = await setUp(t)
    const out = join(bench.dir, 'out')
    const error = await profileCorpusCommand(command('provino', out), bench.io, bench.deps).catch(
      (cause: unknown) => cause,
    )
    expect(error).toBeInstanceOf(BenchError)
    expect((error as BenchError).code).toBe('BENCH_PROFILE_INVALID')
    expect(bench.corpus.events.at(-1)).toBe('release mobx')
    expect(existsSync(join(bench.runDir, 'profile'))).toBe(false)
    // The half-filled output directory goes too, so the same --out works the next time.
    expect(existsSync(out)).toBe(false)
  })

  test("provino: a run that exits as this build's stored candidate run did, with its test counts, passes; one that dies before its summary does not", async (t) => {
    const stored = { exitCode: 1, tests: { total: 1, failed: 1 } }
    const matched = await setUp(t, {
      profiles: provinoProfiles,
      stored,
      result: { exitCode: 1, output: 'FAIL a.test.js\nTests:       1 failed, 1 total' },
    })
    const out = join(matched.dir, 'out')
    expect(await profileCorpusCommand(command('provino', out), matched.io, matched.deps)).toBe(0)
    const summary = JSON.parse(await readFile(join(out, 'summary.json'), 'utf8')) as ProfileSummary
    expect(summary.failure).toBeUndefined()
    expect(summary.notes).toContain(
      "provino jest's timed runs count when they exit 0, or exit 1 with 1 failed of 1 tests as this build's stored candidate run did (the R6 read); any other run voids the suite",
    )

    const died = await setUp(t, {
      profiles: provinoProfiles,
      stored,
      result: { exitCode: 1, output: 'Error: an unknown option' },
    })
    const diedOut = join(died.dir, 'out')
    expect(await profileCorpusCommand(command('provino', diedOut), died.io, died.deps)).toBe(1)
    const failed = JSON.parse(
      await readFile(join(diedOut, 'summary.json'), 'utf8'),
    ) as ProfileSummary
    expect(failed.failure).toBe('exited 1; reported failure')
  })

  test('provino: a stored run that cannot be read leaves the plain rule, and says why', async (t) => {
    const bench = await setUp(t, {
      profiles: provinoProfiles,
      readFails: true,
      result: { exitCode: 1, output: 'Tests:       1 failed, 1 total' },
    })
    const out = join(bench.dir, 'out')
    expect(await profileCorpusCommand(command('provino', out), bench.io, bench.deps)).toBe(1)
    const summary = JSON.parse(await readFile(join(out, 'summary.json'), 'utf8')) as ProfileSummary
    expect(summary.notes).toContain(
      'the stored candidate run of this build could not be read (no reference run 1), so the profiled run must exit 0',
    )
  })

  test('on a packed build, a loading row whose rule matches nothing in it is noted, so its 0 never reads as no cost', async (t) => {
    const bench = await setUp(t, { profiles: provinoProfiles })
    const out = join(bench.dir, 'out')
    expect(await profileCorpusCommand(command('provino', out), bench.io, bench.deps)).toBe(0)
    const summary = JSON.parse(await readFile(join(out, 'summary.json'), 'utf8')) as ProfileSummary
    const unmatched = summary.notes.filter((note) => note.includes('matches nothing in this build'))
    expect(unmatched.map((note) => /^the (\S+) row/.exec(note)?.[1])).toEqual([
      'record-build',
      'transform-cache-read',
      'context-create',
    ])
  })

  test('refuses a subject whose own argv sets a flag the profiled run adds', () => {
    for (const arg of [
      '--json',
      '--outputFile=x.json',
      '--maxWorkers=2',
      '-w',
      '--runInBand',
      '-i',
    ]) {
      const command = fakeCommand('/b/cli.js', ['--ci', arg], '1')
      expect(() => checkAddedFlags(command, 'mobx'), arg).toThrow(BenchError)
    }
    expect(() =>
      checkAddedFlags(fakeCommand('/b/cli.js', ['--ci', '--color=true'], '1'), 'x'),
    ).not.toThrow()
  })

  test('the comparable pair: the same --maxWorkers gives both runners the same flag; without it Jest runs in band', () => {
    expect(corpusWorkers('jest', undefined)).toEqual({
      args: ['--runInBand'],
      label: 'in band (1 process)',
    })
    expect(corpusWorkers('provino', undefined)).toEqual({ args: [], label: 'default workers' })
    expect(corpusWorkers('jest', 1)).toEqual({ args: ['--maxWorkers=1'], label: '--maxWorkers=1' })
    expect(corpusWorkers('provino', 1)).toEqual({
      args: ['--maxWorkers=1'],
      label: '--maxWorkers=1',
    })
  })
})

describe('the command line of a corpus profile', () => {
  test('takes an R6 repository id with --runner provino or jest', () => {
    expect(
      parseCli(['profile', 'mobx', '--runner', 'jest', '--cache', 'cold', '--maxWorkers', '2']),
    ).toEqual({
      command: 'profile',
      target: { kind: 'corpus', repo: 'mobx', runner: 'jest', cache: 'cold', maxWorkers: 2 },
      intervalUs: 1000,
      out: undefined,
      timeoutMs: 30 * 60_000,
    })
    expect(parseCli(['profile', 'jest-extended', '--runner', 'provino'])).toMatchObject({
      target: { kind: 'corpus', repo: 'jest-extended', runner: 'provino', cache: 'warm' },
    })
  })

  test('refuses provino-native, --bin, --isolation and --pool with exit 2, and names the R6 repositories for any other name', async () => {
    for (const argv of [
      ['profile', 'mobx', '--runner', 'provino-native'],
      ['profile', 'mobx', '--runner', 'provino', '--bin', 'built'],
      ['profile', 'mobx', '--runner', 'provino', '--isolation', 'realm'],
      ['profile', 'mobx', '--runner', 'jest', '--pool', 'forks'],
      ['profile', 'mobx', '--runner', 'jest', '--runner', 'provino'],
    ]) {
      const stderr: string[] = []
      const code = await runCli(argv, { out: () => {}, err: (text) => stderr.push(text) })
      expect(code, argv.join(' ')).toBe(2)
      expect(stderr[0], argv.join(' ')).toMatch(/BENCH_USAGE/)
    }
    expect(() => parseCli(['profile', 'mobx', '--runner', 'provino', '--bin', 'built'])).toThrow(
      /--bin does not apply to a corpus subject/,
    )
    expect(() => parseCli(['profile', 'nx', '--runner', 'jest'])).toThrow(
      /or an R6 corpus repository \(jest-extended, react-hook-form, mobx, swr, styled-components\)/,
    )
  })
})
