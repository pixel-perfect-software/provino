import assert from 'node:assert/strict'
import { test } from 'provino'
import { BenchError } from '../errors.ts'
import { type PinnedRecordOptions, pinnedRecordJson, TUNED } from '../internal/test-helpers.ts'
import {
  type DayInput,
  evaluateDays,
  formatDays,
  PINNED_DAYS_MAX_SPREAD,
  PINNED_DAYS_MIN,
  parseDayRecord,
} from './days.ts'

function input(date: string, options?: PinnedRecordOptions): DayInput {
  const source = `${date.slice(0, 10)}.json`
  return { source, record: parseDayRecord(pinnedRecordJson(date, options), source) }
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
    input(THREE[2] as string, { tuning: { ...TUNED, smt: 'on' } }),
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
    ['cores', { tuning: { ...TUNED, pinnedCores: '2-4', isolatedCores: '2-4' } }, /pinned cores/],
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

test('records from another kernel, core count, memory or commit are not compared', () => {
  for (const [name, change, pattern] of [
    ['kernel', { osRelease: '6.9.0' }, /kernel/],
    ['cores', { cpuCount: 8 }, /CPU count/],
    ['memory', { memoryMb: 16384 }, /memory/],
    ['commit', { sha: 'b'.repeat(40) }, /commit/],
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

test('a Jest result that did not pass is a problem and is never counted', () => {
  const verdict = evaluateDays([
    input(THREE[0] as string),
    input(THREE[1] as string),
    input(THREE[2] as string, { ok: false }),
  ])
  assert.equal(verdict.ok, false)
  assert.match(verdict.problems.join('\n'), /2026-12-12\.json.*did not pass/)
  assert.ok(verdict.rows.every((row) => row.source !== '2026-12-12.json'))
})

test('two Jest app-500 results for one cache state are a problem, not last-wins', () => {
  const verdict = evaluateDays([
    input(THREE[0] as string),
    input(THREE[1] as string),
    input(THREE[2] as string, { duplicateWarm: true }),
  ])
  assert.equal(verdict.ok, false)
  assert.match(verdict.problems.join('\n'), /2026-12-12\.json has more than one Jest app-500 warm/)
})

test('a deviation that would print as the limit prints with more digits', () => {
  // The mean of 100, 100, 100 and c is (300 + c) / 4; c = 102.7 is 2.00039% above it.
  const days = ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']
  const verdict = evaluateDays(
    days.map((day, index) => input(`${day}T08:00:00.000Z`, { warm: index === 3 ? 102.7 : 100 })),
  )
  assert.equal(verdict.ok, false)
  assert.doesNotMatch(formatDays(verdict).join('\n'), /\+2\.000%/)
  assert.match(verdict.problems.join('\n'), /over the 2% limit/)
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
    [
      JSON.stringify({ ...JSON.parse(pinnedRecordJson(THREE[0] as string)), results: 'x' }),
      /results/,
    ],
    [
      JSON.stringify({
        ...JSON.parse(pinnedRecordJson(THREE[0] as string)),
        machine: {
          ...JSON.parse(pinnedRecordJson(THREE[0] as string)).machine,
          tuning: { governor: 1 },
        },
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
