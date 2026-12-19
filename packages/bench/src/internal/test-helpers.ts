import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ProcessResult } from '@provino/harness'
import type {
  BenchFloor,
  BenchLabel,
  BenchRecord,
  BenchResult,
  BenchTuning,
  IsolationMode,
  RunEnvironment,
  TestContext,
} from '@provino/types'
import { BenchError, type BenchErrorCode } from '../errors.ts'
import { runPlanned } from '../exec.ts'
import type { StatusParity } from '../parity.ts'
import { buildRecord } from '../report.ts'
import { PACKAGE_DIR, type RunnerPlan } from '../suites.ts'

/**
 * A test context that can run a cleanup when its test ends: Provino's (`onTestFinished`) or
 * node:test's (`after`). `run-bench.test.ts` is still on node:test (`tooling/provino/bootstrap.json`),
 * so the helpers below serve both until it moves.
 */
type TestEnd = Pick<TestContext, 'onTestFinished'> | { after(fn: () => unknown): void }

function whenTestEnds(t: TestEnd, cleanup: () => Promise<void>): void {
  if ('onTestFinished' in t) t.onTestFinished(cleanup)
  else t.after(cleanup)
}

/**
 * Makes a temp directory named `<prefix>…` under the OS temp dir and removes it when the test
 * ends.
 * @internal
 */
export async function scratch(t: TestEnd, prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  whenTestEnds(t, () => rm(dir, { recursive: true, force: true }))
  return dir
}

/**
 * Makes a directory for generated suites that a runner can run: under the bench package's
 * gitignored `.suites/`, because the suites import `date-fns`, `lodash` and `zod`, which resolve
 * from the package's `node_modules` and not from the OS temp dir. It is removed when the test ends.
 * @internal
 */
export async function scratchSuites(t: TestEnd): Promise<string> {
  const parent = join(PACKAGE_DIR, '.suites')
  await mkdir(parent, { recursive: true })
  const dir = await mkdtemp(join(parent, 'test-'))
  whenTestEnds(t, () => rm(dir, { recursive: true, force: true }))
  return dir
}

/**
 * A predicate for `assert.rejects` and `assert.throws`: the error is a `BenchError` with this code.
 * @internal
 */
export function code(expected: BenchErrorCode): (error: unknown) => boolean {
  return (error) => error instanceof BenchError && error.code === expected
}

// `IsolationMode` (packages/types/src/bench.ts): the four tiers and the runner's own default.
const ISOLATION_MODES: readonly string[] = [
  'none',
  'registry',
  'realm',
  'process',
  'runner-default',
] satisfies readonly IsolationMode[]

type Fields = Readonly<Record<string, unknown>>

function isObject(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function object(value: unknown, where: string): Fields {
  assert.ok(isObject(value), `${where} must be an object`)
  return value
}

function str(from: Fields, key: string, where: string): void {
  assert.equal(typeof from[key], 'string', `${where}.${key} must be a string`)
}

// A NaN or an Infinity becomes `null` in JSON, so a number that came from a file must be finite.
function num(from: Fields, key: string, where: string, optional = false): void {
  if (optional && !(key in from)) return
  const value = from[key]
  assert.ok(
    typeof value === 'number' && Number.isFinite(value),
    `${where}.${key} must be a finite number; got ${JSON.stringify(value)}`,
  )
}

function bool(from: Fields, key: string, where: string): void {
  assert.equal(typeof from[key], 'boolean', `${where}.${key} must be a boolean`)
}

function optionalStr(from: Fields, key: string, where: string): void {
  if (key in from) str(from, key, where)
}

function noExtra(from: Fields, allowed: readonly string[], where: string): void {
  for (const key of Object.keys(from)) {
    assert.ok(allowed.includes(key), `${where} has an unexpected field ${key}`)
  }
}

// `record.floors`: each entry's fields and every reading's, strictly.
function assertFloors(floors: unknown): void {
  assert.ok(Array.isArray(floors), 'record.floors must be an array')
  floors.forEach((entry: unknown, index) => {
    const where = `record.floors[${index}]`
    const floor = object(entry, where)
    noExtra(floor, ['benchId', 'method', 'slots', 'readings'], where)
    str(floor, 'benchId', where)
    assert.equal(floor.method, 'real-timers-and-children-in-band', `${where}.method is invalid`)
    num(floor, 'slots', where)
    const readings = floor.readings
    assert.ok(Array.isArray(readings), `${where}.readings must be an array`)
    readings.forEach((item: unknown, at) => {
      const place = `${where}.readings[${at}]`
      const reading = object(item, place)
      noExtra(
        reading,
        [
          'runner',
          'version',
          'isolation',
          'ok',
          'problem',
          'files',
          'floorMs',
          'criticalPathMs',
          'criticalPathFile',
          'workMs',
          'timersMs',
          'childrenMs',
          'droppedEvents',
        ],
        place,
      )
      for (const key of ['runner', 'version']) str(reading, key, place)
      assert.ok(
        ISOLATION_MODES.includes(String(reading.isolation)),
        `${place}.isolation is invalid`,
      )
      bool(reading, 'ok', place)
      optionalStr(reading, 'problem', place)
      optionalStr(reading, 'criticalPathFile', place)
      for (const key of [
        'files',
        'floorMs',
        'criticalPathMs',
        'workMs',
        'timersMs',
        'childrenMs',
        'droppedEvents',
      ]) {
        num(reading, key, place)
      }
    })
  })
}

/**
 * Strictly checks that a value is a `BenchRecord`, field by field: `BenchRecord`, `RunRef`, the
 * machine (`RunEnvironment` plus `id`), each `BenchResult`, `BenchSubject` and `WallStats`.
 * Numbers must be finite, the label and cache state valid, and `schemaVersion` 1. No unknown field
 * is allowed, so a verdict or parity field added to a record fails.
 * @internal
 */
export function assertBenchRecord(value: unknown): asserts value is BenchRecord {
  const record = object(value, 'record')
  noExtra(record, ['schemaVersion', 'label', 'ref', 'machine', 'results', 'floors'], 'record')
  assert.equal(record.schemaVersion, 1, 'record.schemaVersion must be 1')
  assert.ok(
    ['local', 'desktop', 'pinned'].includes(String(record.label)),
    'record.label is invalid',
  )

  const ref = object(record.ref, 'record.ref')
  noExtra(ref, ['sha', 'date', 'dirty', 'release'], 'record.ref')
  str(ref, 'sha', 'record.ref')
  str(ref, 'date', 'record.ref')
  assert.ok(!Number.isNaN(Date.parse(String(ref.date))), 'record.ref.date must be a date')
  bool(ref, 'dirty', 'record.ref')
  optionalStr(ref, 'release', 'record.ref')

  const machine = object(record.machine, 'record.machine')
  noExtra(
    machine,
    [
      'os',
      'osRelease',
      'arch',
      'cpuModel',
      'cpuCount',
      'memoryMb',
      'node',
      'runners',
      'ci',
      'id',
      'governor',
      'tuning',
    ],
    'record.machine',
  )
  for (const key of ['os', 'osRelease', 'arch', 'cpuModel', 'node', 'id']) {
    str(machine, key, 'record.machine')
  }
  num(machine, 'cpuCount', 'record.machine')
  num(machine, 'memoryMb', 'record.machine')
  bool(machine, 'ci', 'record.machine')
  optionalStr(machine, 'governor', 'record.machine')
  if (machine.tuning !== undefined) {
    const tuning = object(machine.tuning, 'record.machine.tuning')
    noExtra(
      tuning,
      [
        'governor',
        'turbo',
        'turboControl',
        'smt',
        'pinnedCores',
        'isolatedCores',
        'onlineCores',
        'container',
        'networkOff',
      ],
      'record.machine.tuning',
    )
    for (const key of [
      'governor',
      'turbo',
      'turboControl',
      'smt',
      'pinnedCores',
      'isolatedCores',
      'onlineCores',
    ]) {
      str(tuning, key, 'record.machine.tuning')
    }
    bool(tuning, 'container', 'record.machine.tuning')
    bool(tuning, 'networkOff', 'record.machine.tuning')
  }
  const runners = object(machine.runners, 'record.machine.runners')
  for (const key of Object.keys(runners)) str(runners, key, 'record.machine.runners')

  if (record.floors !== undefined) assertFloors(record.floors)

  assert.ok(Array.isArray(record.results), 'record.results must be an array')
  record.results.forEach((entry: unknown, index) => {
    const where = `record.results[${index}]`
    const result = object(entry, where)
    noExtra(
      result,
      [
        'benchId',
        'subject',
        'cache',
        'wall',
        'peakRssMb',
        'cpuUserMs',
        'cpuSysMs',
        'instructions',
        'ok',
        'expectedExit',
      ],
      where,
    )
    str(result, 'benchId', where)
    assert.ok(['cold', 'warm'].includes(String(result.cache)), `${where}.cache is invalid`)
    bool(result, 'ok', where)
    for (const key of ['peakRssMb', 'cpuUserMs', 'cpuSysMs', 'instructions']) {
      num(result, key, where, true)
    }
    if (result.expectedExit !== undefined) {
      const expected = object(result.expectedExit, `${where}.expectedExit`)
      noExtra(expected, ['exitCode', 'tests'], `${where}.expectedExit`)
      num(expected, 'exitCode', `${where}.expectedExit`)
      const tests = object(expected.tests, `${where}.expectedExit.tests`)
      noExtra(tests, ['total', 'failed'], `${where}.expectedExit.tests`)
      num(tests, 'total', `${where}.expectedExit.tests`)
      num(tests, 'failed', `${where}.expectedExit.tests`)
    }

    const subject = object(result.subject, `${where}.subject`)
    noExtra(
      subject,
      ['runner', 'version', 'isolation', 'command', 'configPath'],
      `${where}.subject`,
    )
    for (const key of ['runner', 'version', 'isolation', 'command']) {
      str(subject, key, `${where}.subject`)
    }
    assert.ok(
      ISOLATION_MODES.includes(String(subject.isolation)),
      `${where}.subject.isolation must be one of ${ISOLATION_MODES.join(', ')}; got ${JSON.stringify(subject.isolation)}`,
    )
    optionalStr(subject, 'configPath', `${where}.subject`)

    const wall = object(result.wall, `${where}.wall`)
    noExtra(
      wall,
      [
        'runs',
        'medianMs',
        'q1Ms',
        'q3Ms',
        'minMs',
        'maxMs',
        'ciLowMs',
        'ciHighMs',
        'cv',
        'samplesMs',
      ],
      `${where}.wall`,
    )
    for (const key of [
      'runs',
      'medianMs',
      'q1Ms',
      'q3Ms',
      'minMs',
      'maxMs',
      'ciLowMs',
      'ciHighMs',
      'cv',
    ]) {
      num(wall, key, `${where}.wall`)
    }
    assert.ok(Number.isInteger(wall.runs), `${where}.wall.runs must be an integer`)
    const samples = wall.samplesMs
    assert.ok(
      Array.isArray(samples) &&
        samples.every((sample) => typeof sample === 'number' && Number.isFinite(sample)),
      `${where}.wall.samplesMs must be finite numbers`,
    )
    assert.equal(samples.length, wall.runs, `${where}.wall.runs must equal the sample count`)
  })
}

/**
 * A status parity with `matched` of `total` reference tests matching; `extra` overrides any field.
 * @internal
 */
export function parityOf(
  matched: number,
  total: number,
  extra: Partial<StatusParity> = {},
): StatusParity {
  return {
    candidate: 'provino',
    ok: matched === total,
    referenceTests: total,
    statusMatched: matched,
    candidateOnlyTests: 0,
    files: 1,
    filesMatched: 1,
    failing: [],
    assertionDiffs: [],
    ...extra,
  }
}

/**
 * The kill-check table row of `suite` as a pattern: its parity, then each cache state's ratio
 * (identical samples, so its CI is the ratio itself) with its bar (`<=1.00` pass warm, `reported`
 * cold) and the target.
 * @internal
 */
export function speedRow(
  suite: string,
  parity: string,
  warm: string,
  cold: string,
  targets: { readonly warm?: string; readonly cold?: string } = {},
): RegExp {
  const esc = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const cell = (ratio: string, bar: string, target: string): string =>
    `${esc(ratio)} \\(${esc(ratio)}-${esc(ratio)}\\) +${bar} +${esc(target)}`
  return new RegExp(
    `${esc(suite)} +${esc(parity)} +${cell(warm, '<=1\\.00 pass', targets.warm ?? '0.50: met')} +${cell(cold, 'reported', targets.cold ?? '0.80: met')}`,
  )
}

/**
 * A fixed test machine with these runner versions.
 * @internal
 */
export function testEnvironment(runners: Readonly<Record<string, string>>): RunEnvironment {
  return {
    os: 'darwin',
    osRelease: '27.2.0',
    arch: 'arm64',
    cpuModel: 'Test CPU',
    cpuCount: 8,
    memoryMb: 16384,
    node: 'v24.0.0',
    runners,
    ci: false,
  }
}

/**
 * A clean-tree record of `results` on the test machine (`testEnvironment`), with machine id
 * `<label>-darwin-arm64`. `runners` are the versions its machine lists.
 * @internal
 */
export function testRecord(
  results: readonly BenchResult[],
  label: BenchLabel = 'local',
  runners: Readonly<Record<string, string>> = { jest: '30.5.2' },
  floors?: readonly BenchFloor[],
): BenchRecord {
  return buildRecord({
    label,
    ref: { sha: 'a'.repeat(40), date: '2026-11-02T10:00:00.000Z', dirty: false },
    environment: testEnvironment(runners),
    machineId: `${label}-darwin-arm64`,
    results,
    ...(floors === undefined ? {} : { floors }),
    ...(label === 'pinned' ? { tuning: TUNED } : {}),
  })
}

/**
 * Runs a planned runner for real, from its own cwd with its env on top of this process's, and gives
 * its exit (`exitCode`, `output`). A plan with no command is a failed assertion.
 * @internal
 */
export async function execPlan(plan: RunnerPlan): Promise<ProcessResult> {
  assert.ok(plan.argv[0])
  return await runPlanned(plan, 120_000)
}

/**
 * A machine tuning that meets every condition `pinned` demands.
 * @internal
 */
export const TUNED: BenchTuning = {
  governor: 'performance',
  turbo: 'off',
  turboControl: 'intel_pstate/no_turbo',
  smt: 'off',
  pinnedCores: '2-5',
  isolatedCores: '2-5',
  onlineCores: '0-7',
  container: true,
  networkOff: true,
}

/**
 * What `pinnedRecordJson` can change.
 * @internal
 */
export interface PinnedRecordOptions {
  readonly warm?: number
  readonly cold?: number
  readonly label?: string
  /** `null` leaves the tuning out. */
  readonly tuning?: Readonly<Record<string, unknown>> | null
  readonly node?: string
  readonly jest?: string
  readonly machine?: string
  readonly sha?: string
  readonly osRelease?: string
  readonly cpuCount?: number
  readonly memoryMb?: number
  /** Leaves Jest's results out. */
  readonly withJest?: boolean
  readonly suite?: string
  /** Jest's `ok` for its results. */
  readonly ok?: boolean
  /** Adds a second Jest warm result. */
  readonly duplicateWarm?: boolean
}

/**
 * A saved `pinned` record as `provino-bench` writes it, cut to the fields the three-day check
 * reads plus enough shape to parse. `date` is the day the bench started.
 * @internal
 */
export function pinnedRecordJson(date: string, options: PinnedRecordOptions = {}): string {
  const jest = options.jest ?? '30.5.2'
  const entry = (cache: 'warm' | 'cold', median: number) => ({
    benchId: options.suite ?? 'app-500',
    cache,
    subject: { runner: 'jest', version: jest, isolation: 'runner-default', command: 'jest' },
    wall: { runs: 10, medianMs: median },
    ok: options.ok ?? true,
  })
  const warm = entry('warm', options.warm ?? 1000)
  const results =
    options.withJest === false
      ? []
      : [warm, entry('cold', options.cold ?? 4000), ...(options.duplicateWarm ? [warm] : [])]
  return JSON.stringify({
    schemaVersion: 1,
    label: options.label ?? 'pinned',
    ref: { sha: options.sha ?? 'a'.repeat(40), date, dirty: false },
    machine: {
      os: 'linux',
      osRelease: options.osRelease ?? '6.8.0',
      arch: 'x64',
      cpuModel: 'Some CPU',
      cpuCount: options.cpuCount ?? 4,
      memoryMb: options.memoryMb ?? 32768,
      node: options.node ?? 'v26.14.0',
      runners: { jest },
      ci: false,
      id: options.machine ?? 'pinned-linux-x64',
      ...(options.tuning === null ? {} : { tuning: options.tuning ?? TUNED }),
    },
    results,
  })
}
