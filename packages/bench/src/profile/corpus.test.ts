import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ProcessResult } from '@provino/harness'
import type { HeldCommand } from '@provino/harness/corpus'
import { describe, expect, test } from 'provino'
import { parseCli } from '../cli-args.ts'
import { runCli } from '../commands.ts'
import { BenchError } from '../errors.ts'
import { type FakeCorpus, fakeCorpusHost, fakeTree } from '../internal/fake-corpus.ts'
import { scratch } from '../internal/test-helpers.ts'
import { makeRepo } from '../internal/test-repo.ts'
import {
  type CorpusProfileDeps,
  corpusWorkerArgs,
  corpusWorkersMode,
  profileCorpusCommand,
  withNodeArgs,
} from './corpus.ts'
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

/** A Jest `--json` report of one passing file, as both runners write it. */
function jestReport(cwd: string): string {
  return JSON.stringify({
    startTime: 0,
    success: true,
    numTotalTests: 1,
    numPassedTests: 1,
    numFailedTests: 0,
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
        status: 'passed',
        message: '',
        startTime: 0,
        endTime: 5,
        assertionResults: [
          {
            ancestorTitles: [],
            title: 't',
            fullName: 't',
            status: 'passed',
            failureMessages: [],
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
  } = {},
) {
  const dir = await scratch(t, 'corpus-profile-')
  const repoRoot = join(dir, 'repo')
  await makeRepo(repoRoot)
  const candidateDir = join(dir, '_provino', 'k1')
  const distDir = join(candidateDir, 'node_modules', 'provino', 'dist')
  await mkdir(distDir, { recursive: true })
  await writeFile(join(distDir, 'cli.js'), '')
  await writeFile(join(distDir, 'loading.js'), '// ../loader/src/internal/registry.ts\n')
  await writeFile(join(distDir, 'shared.js'), '// ../core/src/index.ts\n')
  const dist = await realpath(distDir)
  const { cwd, jestCache } = fakeTree(dir, 'mobx')
  await mkdir(cwd, { recursive: true })
  const corpus: FakeCorpus = fakeCorpusHost(dir, { candidateDir })
  const runs: { argv: readonly string[]; envOnly: boolean | undefined; cwd: string }[] = []
  const run: NonNullable<CorpusProfileDeps['run']> = async (request) => {
    runs.push({ argv: request.argv, envOnly: request.envOnly, cwd: request.cwd })
    request.onGroup?.(2000 + runs.length)
    options.onRun?.(request.argv)
    const cpuDir = flagValue(request.argv, '--cpu-prof-dir')
    const report = flagValue(request.argv, '--outputFile')
    if (cpuDir !== undefined) {
      const texts = options.profiles?.(dist, await realpath(cwd)) ?? []
      for (const [index, text] of texts.entries()) {
        await writeFile(join(cpuDir, `CPU.${index}.cpuprofile`), text)
      }
    }
    if (report !== undefined) await writeFile(report, jestReport(cwd))
    await mkdir(jestCache, { recursive: true })
    const result: ProcessResult = {
      exitCode: 0,
      signal: null,
      timedOut: false,
      output: '',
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
  return { dir, cwd, jestCache, dist, corpus, runs, stdout, stderr, io, deps }
}

// Provino's coordinator and one worker, in the packed dist: the worker's file run evaluates the
// tree's `react` through the loader, links, and runs a test body.
function provinoProfiles(dist: string, tree: string): readonly string[] {
  const at = (fn: string, file: string): Spec => [fn, `${dist.slice(1)}/${file}`]
  const inTree = (fn: string, file: string): Spec => [fn, `${tree.slice(1)}/${file}`]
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

// Jest in band: jest-runtime evaluates mobx; jest-circus runs a test body.
function jestProfiles(_dist: string, tree: string): readonly string[] {
  const inTree = (fn: string, file: string): Spec => [fn, `${tree.slice(1)}/${file}`]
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
    expect(bench.corpus.events).toEqual([
      'probe',
      'candidate',
      'hold mobx',
      'projects mobx',
      'release mobx',
    ])
    expect(bench.stderr[0]).toBe('probe: the sandbox holds')
    // The warm-up has no profiling flags; the profiled run gives Node its flags before the bin.
    expect(bench.runs.length).toBe(2)
    const [warm, profiled] = bench.runs
    const runDir = join(bench.dir, 'corpus', 'mobx', 'runs', 'mobx', 'bench')
    const bin = join(bench.dir, '_provino', 'k1', 'node_modules/provino/dist/cli.js')
    expect(warm?.argv).toEqual(['/node', bin, 'jest', '--ci'])
    expect(profiled?.argv).toEqual([
      '/node',
      '--cpu-prof',
      `--cpu-prof-dir=${join(runDir, 'profile', 'cpu')}`,
      '--cpu-prof-interval=1000',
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
    expect((await readdir(join(out, 'cpu'))).length).toBe(2)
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
    expect(summary.evaluation?.rule).toBe('jest-runtime')
    expect(summary.evaluation?.byPackage).toEqual([{ name: 'mobx', ms: 2 }])
    expect(summary.workerPhases).toEqual([])
  })

  test('a run that wrote no profile is refused, and the tree is still released and its profile directory removed', async (t) => {
    const bench = await setUp(t)
    const error = await profileCorpusCommand(
      command('provino', join(bench.dir, 'out')),
      bench.io,
      bench.deps,
    ).catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(BenchError)
    expect((error as BenchError).code).toBe('BENCH_PROFILE_INVALID')
    expect(bench.corpus.events.at(-1)).toBe('release mobx')
    expect(existsSync(join(bench.dir, 'corpus', 'mobx', 'runs', 'mobx', 'bench', 'profile'))).toBe(
      false,
    )
  })

  test('Node flags go to Node inside the wrap, before its own arguments and the bin', () => {
    const held: HeldCommand = {
      argv: [
        '/usr/bin/sandbox-exec',
        '-p',
        '(version 1)',
        '/node',
        '--conditions=x',
        '/b/cli.js',
        'jest',
      ],
      nodeArgs: ['--conditions=x'],
      bin: '/b/cli.js',
      args: ['jest'],
      version: '1',
    }
    expect(withNodeArgs(held, ['--cpu-prof'])).toEqual([
      '/usr/bin/sandbox-exec',
      '-p',
      '(version 1)',
      '/node',
      '--cpu-prof',
      '--conditions=x',
      '/b/cli.js',
      'jest',
    ])
    expect(() => withNodeArgs({ ...held, bin: '/elsewhere.js' }, [])).toThrow(BenchError)
  })

  test('the comparable pair: the same --maxWorkers gives both runners the same flag; without it Jest runs in band', () => {
    expect(corpusWorkerArgs('jest', undefined)).toEqual(['--runInBand'])
    expect(corpusWorkerArgs('provino', undefined)).toEqual([])
    expect(corpusWorkerArgs('jest', 1)).toEqual(['--maxWorkers=1'])
    expect(corpusWorkerArgs('provino', 1)).toEqual(['--maxWorkers=1'])
    expect(corpusWorkersMode('jest', undefined)).toBe('in band (1 process)')
    expect(corpusWorkersMode('provino', undefined)).toBe('default workers')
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
