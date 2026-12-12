import type { RunEnvironment, RunRef } from '@provino/types'
import { describe, expect, test } from 'provino'
import type { CpuProfile } from './cpuprofile.ts'
import type { PhaseRoots } from './phases.ts'
import {
  formatProfileSummary,
  PROFILE_HEADER,
  type ProfileMeta,
  type RunFacts,
  roleOf,
  summarizeProfiles,
} from './summary.ts'
import { fakeProfile as fake, type Spec } from './test-support.ts'

const ROOTS: PhaseRoots = { kind: 'source', root: '/repo/packages' }
const environment: RunEnvironment = {
  os: 'linux',
  osRelease: '1',
  arch: 'x64',
  cpuModel: 'test cpu',
  cpuCount: 4,
  memoryMb: 1024,
  ci: false,
  node: 'v24.0.0',
  runners: {},
}
const ref: RunRef = { sha: 'abcdef0123456', date: '2026-01-01T00:00:00.000Z', dirty: false }
const meta: ProfileMeta = {
  environment,
  ref,
  target: 'app-2',
  runner: 'provino-native',
  bin: 'source',
  cache: 'warm',
  pool: 'forks',
  intervalUs: 1000,
  roots: ROOTS,
  evaluation: 'runner-phases',
  repoRoot: '/repo',
  failure: undefined,
  notes: [],
}
const facts: RunFacts = {
  files: [
    { file: 'a.test.js', status: 'passed', durationMs: 10 },
    { file: 'b.test.js', status: 'passed', durationMs: 30 },
  ],
  testsByStatus: { passed: 4 },
  success: true,
}

const CLI: Spec = ['main', 'packages/provino/src/cli.ts']
const BOOT: Spec = ['', 'packages/orchestrator/src/worker/bootstrap.ts']
const START: Spec = ['startWorker', 'packages/orchestrator/src/worker/start.ts']
const RUN_FILE: Spec = ['runFile', 'packages/orchestrator/src/worker/runtime/runner.ts']
const CALL: Spec = ['provinoUserCall', 'packages/core/src/executor/user-call.ts']
const USER: Spec = ['body', 'packages/bench/.suites/app-2/native/tests/a.test.js']
const IDLE: Spec = ['(idle)', '']
const RUN_PROJECT: Spec = ['runProject', 'packages/orchestrator/src/run.ts']
const IDLE_PATH: readonly Spec[] = [IDLE]

const coordinator = (): CpuProfile =>
  fake({
    source: 'coordinator.cpuprofile',
    start: 0,
    end: 10_000,
    paths: [
      [CLI, RUN_PROJECT],
      [CLI, IDLE],
    ],
    samples: [
      [0, 1000],
      [0, 1000],
      [1, 1000],
    ],
  })

// Samples are 1 ms apart: two in the start window, one in importFile (a runFile frame), one in a
// test body, one idle. The last sample runs to the end time.
const worker = (start = 2000, end = 8000): CpuProfile =>
  fake({
    source: 'worker.cpuprofile',
    start,
    end,
    paths: [
      [BOOT, START],
      [BOOT, RUN_FILE],
      [BOOT, RUN_FILE, CALL, USER],
      [BOOT, IDLE],
    ],
    samples: [
      [0, 1000],
      [0, 1000],
      [1, 1000],
      [2, 1000],
      [3, 1000],
    ],
  })

test('a process is a coordinator, a worker, both, or neither, by the files in its call tree', () => {
  expect(roleOf(coordinator(), ROOTS)).toBe('coordinator')
  expect(roleOf(worker(), ROOTS)).toBe('worker')
  expect(
    roleOf(fake({ source: 'x', start: 0, end: 1, paths: [[CLI, BOOT]], samples: [] }), ROOTS),
  ).toBe('inline')
  // In band, the coordinator imports the worker entry itself: there is no bootstrap frame.
  const entry: Spec = ['main', 'packages/orchestrator/src/worker/main.ts']
  expect(
    roleOf(fake({ source: 'x', start: 0, end: 1, paths: [[CLI], [entry]], samples: [] }), ROOTS),
  ).toBe('inline')
  expect(roleOf(fake({ source: 'x', start: 0, end: 1, paths: [[USER]], samples: [] }), ROOTS)).toBe(
    'other',
  )
  expect(roleOf(coordinator(), undefined)).toBe('other')
})

test("the workers' phases are totalled, shared out of their CPU, and averaged over the files run", () => {
  const summary = summarizeProfiles([coordinator(), worker()], facts, 1234, meta)
  const row = (phase: string) => summary.workerPhases.find((entry) => entry.phase === phase)
  expect(summary.workers).toBe(1)
  // 4 ms of CPU (the idle ms is left out): 2 in the start window, 1 in importFile, 1 in a test body.
  expect(row('worker-start')).toEqual({
    phase: 'worker-start',
    totalMs: 2,
    share: 0.5,
    meanMsPerFile: 1,
  })
  expect(row('test-runtime')?.totalMs).toBe(1)
  expect(row('test-bodies')).toEqual({
    phase: 'test-bodies',
    totalMs: 1,
    share: 0.25,
    meanMsPerFile: 0.5,
  })
  expect(row('idle')).toEqual({ phase: 'idle', totalMs: 1, share: undefined, meanMsPerFile: 0.5 })
  expect(summary.workerStructural).toEqual([
    { name: 'fork-start', totalMs: 2, share: 0.5, meanMsPerFile: 1 },
  ])
  // The coordinator's rows are apart, and carry no mean per file.
  expect(summary.coordinatorPhases.find((entry) => entry.phase === 'coordinator')).toEqual({
    phase: 'coordinator',
    totalMs: 2,
    share: 1,
    meanMsPerFile: undefined,
  })
  expect(summary.wallMs).toBe(1234)
  expect(summary.files).toEqual({ passed: 2 })
  expect(summary.tests).toEqual({ passed: 4 })
  expect(summary.fileDuration).toEqual({
    medianMs: 20,
    p90Ms: 28,
    maxMs: 30,
    slowest: [
      { file: 'b.test.js', durationMs: 30 },
      { file: 'a.test.js', durationMs: 10 },
    ],
  })
})

test('a worker reports its lifetime, its boot to the first file, and its start offset', () => {
  const summary = summarizeProfiles([coordinator(), worker()], facts, 1, meta)
  const [coord, work] = summary.processes
  expect(coord).toMatchObject({ role: 'coordinator', lifetimeMs: 10, startOffsetMs: undefined })
  expect(work).toMatchObject({
    role: 'worker',
    lifetimeMs: 6,
    // The first file runs at the third sample, 3 ms after the worker's start.
    bootToFirstFileMs: 3,
    startOffsetMs: 2,
  })
  expect(summary.offsetsValid).toBe(true)
})

test("start offsets are dropped when a worker lies outside the coordinator's span", () => {
  const late = worker(9000, 15_000)
  const summary = summarizeProfiles([coordinator(), late], facts, 1, meta)
  expect(summary.offsetsValid).toBe(false)
  expect(summary.offsetsNote).toMatch(/outside the coordinator span/)
  expect(summary.processes.every((entry) => entry.startOffsetMs === undefined)).toBe(true)
  // Phases are still totalled.
  expect(summary.workerPhases.length).toBeGreaterThan(0)
  const alone = summarizeProfiles([worker()], facts, 1, meta)
  expect(alone.offsetsNote).toMatch(/no coordinator profile/)
})

test('the top table is by self time and names the phase; a worker with no file is all start', () => {
  const summary = summarizeProfiles([coordinator(), worker()], facts, 1, meta)
  expect(summary.topSelf[0]).toMatchObject({ ms: 2 })
  expect(summary.topSelf.length).toBeLessThanOrEqual(25)
  const names = summary.topSelf.map((row) => row.name)
  expect(names).toContain('startWorker')
  expect(names).toContain('body')
  const idle = fake({
    source: 'idle.cpuprofile',
    start: 2000,
    end: 4000,
    paths: [[BOOT, START]],
    samples: [[0, 1000]],
  })
  const none = summarizeProfiles([coordinator(), idle], facts, 1, meta)
  expect(none.processes[1]?.bootToFirstFileMs).toBeUndefined()
  expect(none.workerPhases.map((row) => row.phase)).toEqual(['worker-start'])
})

test('a runner with no phase rows is summarized by package only', () => {
  const summary = summarizeProfiles([worker()], undefined, 1, {
    ...meta,
    roots: undefined,
    evaluation: undefined,
  })
  expect(summary.workerPhases).toEqual([])
  expect(summary.coordinatorPhases).toEqual([])
  expect(summary.processes[0]?.role).toBe('other')
  expect(summary.byGroup.length).toBeGreaterThan(0)
})

test('idle is no function and no package, with phase rows or without', () => {
  for (const roots of [ROOTS, undefined]) {
    const summary = summarizeProfiles([coordinator(), worker()], facts, 1, { ...meta, roots })
    expect(summary.topSelf.map((row) => row.name)).not.toContain('(idle)')
    expect(summary.byGroup.map((row) => row.name)).not.toContain('(idle)')
  }
  // The idle row of a phase table is still counted.
  const withPhases = summarizeProfiles([coordinator(), worker()], facts, 1, meta)
  expect(withPhases.workerPhases.find((row) => row.phase === 'idle')?.totalMs).toBe(1)
})

test('a profile that is neither coordinator nor worker is listed and kept out of the phase totals', () => {
  const stray = fake({
    source: 'stray.cpuprofile',
    start: 1000,
    end: 5000,
    paths: [[USER]],
    samples: [[0, 1000]],
  })
  const base = summarizeProfiles([coordinator(), worker()], facts, 1, meta)
  const summary = summarizeProfiles([coordinator(), worker(), stray], facts, 1, meta)
  expect(summary.processes.map((entry) => entry.role)).toEqual(['coordinator', 'worker', 'other'])
  expect(summary.workerPhases).toEqual(base.workerPhases)
  expect(summary.coordinatorPhases).toEqual(base.coordinatorPhases)
  expect(summary.workers).toBe(1)
  expect(formatProfileSummary(summary).join('\n')).toContain('left out of the phase totals')
})

test('the text starts with the profiler header, then the tables and the failure when there is one', () => {
  const summary = summarizeProfiles([coordinator(), worker()], facts, 99, {
    ...meta,
    failure: 'exited 1',
  })
  const lines = formatProfileSummary(summary)
  expect(lines[0]).toBe(PROFILE_HEADER)
  const text = lines.join('\n')
  expect(text).toContain('FAILED: exited 1')
  expect(text).toContain('worker-start')
  expect(text).toContain('fork-start')
  expect(text).toContain('top 4 functions by self time')
  expect(text).toContain('boot to first file 3.0 ms')
})

test('node ids that are far apart give the same summary as dense ones', () => {
  const sparse = (profile: CpuProfile): CpuProfile => {
    const at = (id: number): number => id * 1_000_000
    return {
      ...profile,
      nodes: new Map(
        [...profile.nodes.values()].map((node) => [
          at(node.id),
          {
            ...node,
            id: at(node.id),
            parent: node.parent === undefined ? undefined : at(node.parent),
          },
        ]),
      ),
      samples: profile.samples.map(at),
    }
  }
  const dense = summarizeProfiles([coordinator(), worker()], facts, 1, meta)
  const far = summarizeProfiles([sparse(coordinator()), sparse(worker())], facts, 1, meta)
  expect(far).toEqual(dense)
})

describe('module evaluation, by the package the runner entered', () => {
  const LOADER_RUN: Spec = ['run', 'packages/loader/src/internal/registry.ts']
  const LINK: Spec = ['linkAsync', 'packages/loader/src/internal/records.ts']
  const REACT: Spec = ['', 'tree/node_modules/react/index.js']
  const REACT_INNER: Spec = ['createElement', 'tree/node_modules/react/cjs/react.js']
  const MOBX: Spec = ['', 'tree/node_modules/.pnpm/mobx@6/node_modules/mobx/dist/mobx.js']
  const APP: Spec = ['', 'tree/src/app.js']
  // No file: V8's and Node's own frames, which the walk looks through.
  const VM: Spec = ['runInContext', '']

  test("Provino's is its module-evaluate phase in the workers; a require through the loader counts to the module required", () => {
    const profile = fake({
      source: 'worker.cpuprofile',
      start: 0,
      end: 7000,
      paths: [
        [BOOT, RUN_FILE, LOADER_RUN, APP],
        // The app requires react through the loader: react's own top level and what it calls.
        [BOOT, RUN_FILE, LOADER_RUN, APP, LOADER_RUN, REACT, REACT_INNER],
        [BOOT, RUN_FILE, LOADER_RUN, ['compileFunction', '']],
        [BOOT, RUN_FILE, LINK],
        [BOOT, RUN_FILE, CALL, USER],
      ],
      samples: [
        [0, 1000],
        [1, 1000],
        [1, 1000],
        [2, 1000],
        [3, 1000],
        [4, 1000],
      ],
    })
    const summary = summarizeProfiles([coordinator(), profile], facts, 10, meta)
    expect(summary.evaluation?.rule).toBe('runner-phases')
    // The link and the test body are not evaluation.
    expect(summary.evaluation?.byPackage).toEqual([
      { name: 'react', ms: 2 },
      { name: 'user code', ms: 1 },
      { name: 'runner (no user frame)', ms: 1 },
    ])
    expect(summary.evaluation?.totalMs).toBe(4)
    expect(summary.evaluation?.meanMsPerFile).toBe(2)
    // Over every process's CPU, as Jest's is: the worker's 6 ms and the coordinator's 2.
    expect(summary.evaluation?.cpuMs).toBe(8)
    expect(summary.evaluation?.share).toBe(4 / 8)
    const link = summary.workerStructural.find((row) => row.name === 'link')
    expect(link).toEqual({ name: 'link', totalMs: 1, share: 1 / 6, meanMsPerFile: 0.5 })
    const lines = formatProfileSummary(summary)
    expect(lines).toContain(
      'module evaluation (the module-evaluate phase, in the workers): 4.0 ms, 50.0% of 8.0 ms CPU in every process (idle left out), 2.0 ms a test file',
    )
    expect(lines).toContain('        2.0 ms    50.0%  react')
  })

  test("Jest's is what jest-runtime runs innermost of Jest's packages, its own work in the same no-user-frame row as Provino's; Jest's other work is not", () => {
    const RUNTIME: Spec = [
      'requireModuleOrMock',
      'tree/node_modules/.pnpm/jest-runtime@30/node_modules/jest-runtime/build/index.js',
    ]
    const CIRCUS: Spec = ['callAsyncCircusFn', 'tree/node_modules/jest-circus/build/utils.js']
    const TRANSFORM: Spec = ['transformSource', 'tree/node_modules/@jest/transform/build/index.js']
    const BABEL: Spec = ['transform', 'tree/node_modules/@babel/core/lib/index.js']
    const profile = fake({
      source: 'jest.cpuprofile',
      start: 0,
      end: 7000,
      paths: [
        [RUNTIME, VM, MOBX],
        [RUNTIME, VM, MOBX, RUNTIME, VM, REACT, REACT_INNER],
        [RUNTIME, VM, APP],
        [RUNTIME, TRANSFORM, BABEL],
        [CIRCUS, APP],
        [RUNTIME],
        [IDLE],
      ],
      samples: [
        [0, 1000],
        [1, 1000],
        [2, 1000],
        [3, 1000],
        [4, 1000],
        [5, 1000],
        [6, 1000],
      ],
    })
    const summary = summarizeProfiles([profile], facts, 10, {
      ...meta,
      roots: undefined,
      evaluation: 'jest-runtime',
    })
    expect(summary.evaluation?.rule).toBe('jest-runtime')
    expect(summary.evaluation?.byPackage).toEqual([
      { name: 'mobx', ms: 1 },
      { name: 'react', ms: 1 },
      { name: 'user code', ms: 1 },
      { name: 'runner (no user frame)', ms: 1 },
    ])
    // Of the 6 ms that were not idle, in every process.
    expect(summary.evaluation?.cpuMs).toBe(6)
    expect(summary.evaluation?.share).toBe(4 / 6)
    // Without the rule (a runner with no phases that is not Jest) there is none.
    expect(
      summarizeProfiles([profile], facts, 10, { ...meta, roots: undefined, evaluation: undefined })
        .evaluation,
    ).toBeUndefined()
  })
})

describe('a packed run in band (provino jest with --maxWorkers 1)', () => {
  // One process: the bin's `cli.js` runs the coordinator (`coordinator.js`), whose inline pool
  // imports `worker/main.js` itself, with no `worker/bootstrap.js`. The coordinator's own
  // `runFile` (its dispatch of a file) comes before the worker has started.
  const BUILT_ROOTS: PhaseRoots = { kind: 'built', root: '/repo/dist' }
  const at = (fn: string, chunk: string): Spec => [fn, `dist/${chunk}`]
  const CLI_MAIN = at('main', 'cli.js')
  const inBand = (): CpuProfile =>
    fake({
      source: 'in-band.cpuprofile',
      start: 0,
      end: 9000,
      paths: [
        [CLI_MAIN, at('runProject', 'coordinator.js')],
        [CLI_MAIN, at('runFile$1', 'coordinator.js')],
        [at('startWorker', 'worker/main.js')],
        [
          at('runFile', 'worker/main.js'),
          at('run', 'loading.js'),
          ['', 'node_modules/react/index.js'],
        ],
        [at('runFile', 'worker/main.js'), at('provinoUserCall', 'shared.js'), USER],
        [at('onFileDone', 'coordinator.js')],
        IDLE_PATH,
      ],
      samples: [
        [0, 1000],
        [0, 1000],
        [1, 1000],
        [2, 1000],
        [3, 1000],
        [3, 1000],
        [4, 1000],
        [5, 1000],
        [6, 1000],
      ],
    })
  const inBandMeta: ProfileMeta = { ...meta, bin: 'packed', roots: BUILT_ROOTS }

  test('its one process is the in-band role, and its worker phases are filled', () => {
    expect(roleOf(inBand(), BUILT_ROOTS)).toBe('inline')
    const summary = summarizeProfiles([inBand()], facts, 9, inBandMeta)
    expect(summary.workers).toBe(1)
    const phases = summary.workerPhases.map((row) => row.phase)
    expect(phases).toContain('worker-start')
    expect(phases).toContain('module-evaluate')
    expect(phases).toContain('test-bodies')
    // The process's start before its worker's is the coordinator's, and is no worker start.
    expect(summary.coordinatorPhases.map((row) => row.phase)).toEqual(['coordinator'])
    expect(summary.coordinatorPhases[0]?.totalMs).toBe(3)
    expect(summary.workerPhases.find((row) => row.phase === 'worker-start')?.totalMs).toBe(1)
    const [process] = summary.processes
    expect(process).toMatchObject({ role: 'inline', bootToFirstFileMs: 1, startOffsetMs: 4 })
    expect(summary.offsetsValid).toBe(true)
  })

  test("the worker graph's cold import, which has no worker frame, counts to the coordinator", () => {
    // `loading.js` is evaluated by the entry's static imports, before `worker/main.js`'s body.
    const early = fake({
      source: 'early.cpuprofile',
      start: 0,
      end: 5000,
      paths: [
        [CLI_MAIN, at('runProject', 'coordinator.js')],
        [at('run', 'loading.js')],
        [at('startWorker', 'worker/main.js')],
        [at('runFile', 'worker/main.js'), at('provinoUserCall', 'shared.js'), USER],
      ],
      samples: [
        [0, 1000],
        [1, 1000],
        [2, 1000],
        [3, 1000],
      ],
    })
    const summary = summarizeProfiles([early], facts, 5, inBandMeta)
    const coordinatorMs = summary.coordinatorPhases.reduce((sum, row) => sum + row.totalMs, 0)
    expect(coordinatorMs).toBe(2)
    expect(summary.workerPhases.find((row) => row.phase === 'worker-start')?.totalMs).toBe(1)
    expect(summary.processes[0]).toMatchObject({ bootToFirstFileMs: 1, startOffsetMs: 3 })
  })

  test("its module evaluation is the worker's, over the CPU of every sample in the process", () => {
    const summary = summarizeProfiles([inBand()], facts, 9, inBandMeta)
    expect(summary.evaluation?.byPackage).toEqual([{ name: 'react', ms: 2 }])
    const cpu = (rows: readonly { phase: string; totalMs: number }[]) =>
      rows.filter((row) => row.phase !== 'idle').reduce((sum, row) => sum + row.totalMs, 0)
    // The header's denominator: every process's CPU, idle left out; here, one process.
    expect(summary.evaluation?.cpuMs).toBe(
      cpu(summary.workerPhases) + cpu(summary.coordinatorPhases),
    )
    expect(summary.evaluation?.share).toBe(2 / (summary.evaluation?.cpuMs ?? 0))
  })
})
