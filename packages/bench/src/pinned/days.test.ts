import assert from 'node:assert/strict'
import { test } from 'provino'
import { BenchError } from '../errors.ts'
import {
  type DayInput,
  evaluateDays,
  formatDays,
  PINNED_DAYS_MAX_SPREAD,
  PINNED_DAYS_MIN,
  parseDayRecord,
} from './days.ts'

const TUNING = {
  governor: 'performance',
  turbo: 'off',
  turboControl: 'intel_pstate/no_turbo',
  smt: 'off',
  pinnedCores: '2-5',
  isolatedCores: '2-5',
  onlineCores: '0-7',
  container: true,
  networkOff: true,
  loadAvg1: 0.1,
}

interface Options {
  readonly warm?: number
  readonly cold?: number
  readonly label?: string
  readonly tuning?: Record<string, unknown> | null
  readonly node?: string
  readonly jest?: string
  readonly machine?: string
  readonly withJest?: boolean
  readonly suite?: string
}

function wall(median: number) {
  return { runs: 10, medianMs: median }
}

// A record as `provino-bench` writes it, cut to the fields the check reads plus enough shape to
// parse. `date` is the day the bench started.
function text(date: string, options: Options = {}): string {
  const jest = options.jest ?? '30.5.2'
  const results =
    options.withJest === false
      ? []
      : (['warm', 'cold'] as const).map((cache) => ({
          benchId: options.suite ?? 'app-500',
          cache,
          subject: { runner: 'jest', version: jest, isolation: 'runner-default', command: 'jest' },
          wall: wall(cache === 'warm' ? (options.warm ?? 1000) : (options.cold ?? 4000)),
          ok: true,
        }))
  return JSON.stringify({
    schemaVersion: 1,
    label: options.label ?? 'pinned',
    ref: { sha: 'a'.repeat(40), date, dirty: false },
    machine: {
      os: 'linux',
      osRelease: '6.8.0',
      arch: 'x64',
      cpuModel: 'Some CPU',
      cpuCount: 4,
      memoryMb: 32768,
      node: options.node ?? 'v26.14.0',
      runners: { jest },
      ci: false,
      id: options.machine ?? 'pinned-linux-x64',
      governor: 'performance',
      ...(options.tuning === null ? {} : { tuning: options.tuning ?? TUNING }),
    },
    results,
  })
}

function input(date: string, options?: Options): DayInput {
  const source = `${date.slice(0, 10)}.json`
  return { source, record: parseDayRecord(text(date, options), source) }
}

const THREE = ['2026-12-10T08:00:00.000Z', '2026-12-11T08:00:00.000Z', '2026-12-12T08:00:00.000Z']

test('the bar is 3 days and plus or minus 2%', () => {
  assert.equal(PINNED_DAYS_MIN, 3)
  assert.equal(PINNED_DAYS_MAX_SPREAD, 0.02)
})

test('three days of Jest medians within 2% of their mean pass, warm and cold', () => {
  const verdict = evaluateDays([
    input(THREE[0] as string, { warm: 1000, cold: 4000 }),
    input(THREE[1] as string, { warm: 1010, cold: 4040 }),
    input(THREE[2] as string, { warm: 990, cold: 3960 }),
  ])
  assert.deepEqual(verdict.problems, [])
  assert.equal(verdict.ok, true)
  assert.match(formatDays(verdict).join('\n'), /PASS/)
})

test('a day more than 2% from the mean fails and the line says which and by how much', () => {
  const verdict = evaluateDays([
    input(THREE[0] as string, { warm: 1000 }),
    input(THREE[1] as string, { warm: 1000 }),
    input(THREE[2] as string, { warm: 1100 }),
  ])
  assert.equal(verdict.ok, false)
  const lines = formatDays(verdict).join('\n')
  assert.match(lines, /FAIL/)
  assert.match(lines, /warm.*2026-12-12.*\+6\.452%/)
})

test('the limit is exact: 1.9966% passes and 2.004% fails', () => {
  // Three days at 100 ms and a fourth: the mean is (300 + c) / 4, so c = 102.68 is 1.9966% above it.
  const days = ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']
  const run = (c: number) =>
    evaluateDays(
      days.map((day, index) => input(`${day}T08:00:00.000Z`, { warm: index === 3 ? c : 100 })),
    )
  assert.equal(run(102.68).ok, true)
  const over = run(102.69)
  assert.equal(over.ok, false)
  assert.match(formatDays(over).join('\n'), /\+2\.004%/)
})

test('two records on one day count as two samples but one day', () => {
  const verdict = evaluateDays([
    input('2026-12-10T08:00:00.000Z'),
    input('2026-12-10T20:00:00.000Z'),
    input('2026-12-11T08:00:00.000Z'),
  ])
  assert.equal(verdict.ok, false)
  assert.match(verdict.problems.join('\n'), /3 different days/)
})

test('days are counted in UTC', () => {
  const verdict = evaluateDays([
    input('2026-12-10T23:30:00.000Z'),
    input('2026-12-11T00:30:00.000Z'),
    input('2026-12-12T08:00:00.000Z'),
  ])
  assert.deepEqual(verdict.problems, [])
})

test('only pinned records count, and only a tuned pinned record', () => {
  const local = evaluateDays([
    input(THREE[0] as string),
    input(THREE[1] as string),
    input(THREE[2] as string, { label: 'desktop' }),
  ])
  assert.match(local.problems.join('\n'), /2026-12-12\.json.*desktop/)
  const untuned = evaluateDays([
    input(THREE[0] as string),
    input(THREE[1] as string),
    input(THREE[2] as string, { tuning: { ...TUNING, smt: 'on' } }),
  ])
  assert.match(untuned.problems.join('\n'), /2026-12-12\.json.*smt/)
  const none = evaluateDays([
    input(THREE[0] as string),
    input(THREE[1] as string),
    input(THREE[2] as string, { tuning: null }),
  ])
  assert.match(none.problems.join('\n'), /no tuning/)
})

test('records from different machines, Node or Jest versions are not compared', () => {
  for (const [name, change, pattern] of [
    ['machine', { machine: 'other' }, /machine id/],
    ['node', { node: 'v26.15.0' }, /Node/],
    ['jest', { jest: '30.6.0' }, /Jest/],
    ['cores', { tuning: { ...TUNING, pinnedCores: '2-4', isolatedCores: '2-4' } }, /pinned cores/],
  ] as const) {
    const verdict = evaluateDays([
      input(THREE[0] as string),
      input(THREE[1] as string),
      input(THREE[2] as string, change),
    ])
    assert.equal(verdict.ok, false, name)
    assert.match(verdict.problems.join('\n'), pattern, name)
  }
})

test('a record with no Jest app-500 result is a problem, not skipped', () => {
  const verdict = evaluateDays([
    input(THREE[0] as string),
    input(THREE[1] as string),
    input(THREE[2] as string, { withJest: false }),
  ])
  assert.equal(verdict.ok, false)
  assert.match(verdict.problems.join('\n'), /2026-12-12\.json.*no Jest app-500/)
})

test('no records is a problem', () => {
  const verdict = evaluateDays([])
  assert.equal(verdict.ok, false)
  assert.match(verdict.problems.join('\n'), /no records/)
})

test('a record that is not a bench record is refused with the first wrong path', () => {
  for (const [bad, pattern] of [
    ['not json', /not JSON/],
    [JSON.stringify({ schemaVersion: 2 }), /schemaVersion/],
    [JSON.stringify({ ...JSON.parse(text(THREE[0] as string)), results: 'x' }), /results/],
    [
      JSON.stringify({
        ...JSON.parse(text(THREE[0] as string)),
        machine: { ...JSON.parse(text(THREE[0] as string)).machine, tuning: { governor: 1 } },
      }),
      /machine\.tuning\.governor/,
    ],
  ] as const) {
    assert.throws(
      () => parseDayRecord(bad, 'x.json'),
      (error) =>
        error instanceof BenchError &&
        error.code === 'BENCH_DAYS_INVALID' &&
        pattern.test(error.message),
      bad.slice(0, 30),
    )
  }
})
