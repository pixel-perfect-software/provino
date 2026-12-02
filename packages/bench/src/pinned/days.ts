import type { BenchTuning } from '@provino/types'
import { BenchError } from '../errors.ts'
import { finite, isRecord } from '../internal/guards.ts'
import { mean } from '../stats.ts'
import { tuningConditions } from './tuning.ts'

/**
 * The fewest different calendar days (UTC) T12.14 compares.
 * @public
 */
export const PINNED_DAYS_MIN = 3

/**
 * How far a record's Jest median may be from the mean of all of them: plus or minus 2%.
 * @public
 */
export const PINNED_DAYS_MAX_SPREAD = 0.02

/** The suite whose Jest medians are compared. */
const SUITE = 'app-500'
const CACHES = ['warm', 'cold'] as const
type Cache = (typeof CACHES)[number]

/**
 * The parts of a saved `pinned` record the three-day check reads.
 * @public
 */
export interface DayRecord {
  readonly label: string
  readonly date: string
  readonly sha: string
  readonly machineId: string
  readonly cpuModel: string
  readonly cpuCount: number
  readonly memoryMb: number
  readonly osRelease: string
  readonly node: string
  readonly tuning: BenchTuning | undefined
  /** Jest's results on app-500, by cache state. */
  readonly jest: Readonly<
    Partial<
      Record<Cache, { readonly medianMs: number; readonly version: string; readonly ok: boolean }>
    >
  >
  /** The cache states that have more than one Jest app-500 entry. */
  readonly duplicates: readonly Cache[]
}

/**
 * One saved record and the name it is reported under.
 * @public
 */
export interface DayInput {
  readonly source: string
  readonly record: DayRecord
}

function invalid(source: string, path: string, wanted: string): BenchError {
  return new BenchError('BENCH_DAYS_INVALID', `${source}: ${path} must be ${wanted}`)
}

function field(
  value: Readonly<Record<string, unknown>>,
  key: string,
  path: string,
  source: string,
): unknown {
  if (!(key in value)) throw invalid(source, `${path}.${key}`, 'present')
  return value[key]
}

function text(
  value: Readonly<Record<string, unknown>>,
  key: string,
  path: string,
  source: string,
): string {
  const found = field(value, key, path, source)
  if (typeof found !== 'string') throw invalid(source, `${path}.${key}`, 'a string')
  return found
}

function member<const Allowed extends string>(
  value: Readonly<Record<string, unknown>>,
  key: string,
  allowed: readonly Allowed[],
  path: string,
  source: string,
): Allowed {
  const found = text(value, key, path, source)
  const match = allowed.find((candidate) => candidate === found)
  if (match === undefined) throw invalid(source, `${path}.${key}`, `one of ${allowed.join(', ')}`)
  return match
}

function flag(
  value: Readonly<Record<string, unknown>>,
  key: string,
  path: string,
  source: string,
): boolean {
  const found = field(value, key, path, source)
  if (typeof found !== 'boolean') throw invalid(source, `${path}.${key}`, 'true or false')
  return found
}

function count(
  value: Readonly<Record<string, unknown>>,
  key: string,
  path: string,
  source: string,
): number {
  const found = field(value, key, path, source)
  if (!finite(found)) throw invalid(source, `${path}.${key}`, 'a number')
  return found
}

function parseTuning(value: unknown, source: string): BenchTuning | undefined {
  if (value === undefined) return undefined
  const path = 'machine.tuning'
  if (!isRecord(value)) throw invalid(source, path, 'an object')
  return {
    governor: text(value, 'governor', path, source),
    turbo: member(value, 'turbo', ['off', 'on', 'unknown'], path, source),
    turboControl: text(value, 'turboControl', path, source),
    smt: member(value, 'smt', ['off', 'on', 'unsupported', 'unknown'], path, source),
    pinnedCores: text(value, 'pinnedCores', path, source),
    isolatedCores: text(value, 'isolatedCores', path, source),
    onlineCores: text(value, 'onlineCores', path, source),
    container: flag(value, 'container', path, source),
    networkOff: flag(value, 'networkOff', path, source),
  }
}

/**
 * Reads a saved record's JSON for the three-day check, refusing what is not a bench record with
 * `BENCH_DAYS_INVALID` and the first wrong path. A key it doesn't read is ignored.
 * @public
 */
export function parseDayRecord(json: string, source: string): DayRecord {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch (cause) {
    throw new BenchError('BENCH_DAYS_INVALID', `${source}: not JSON`, { cause })
  }
  if (!isRecord(value)) throw invalid(source, 'record', 'an object')
  if (value.schemaVersion !== 1) throw invalid(source, 'schemaVersion', '1')
  const label = text(value, 'label', 'record', source)
  const ref = field(value, 'ref', 'record', source)
  if (!isRecord(ref)) throw invalid(source, 'ref', 'an object')
  const date = text(ref, 'date', 'ref', source)
  if (Number.isNaN(Date.parse(date))) throw invalid(source, 'ref.date', 'a date')
  const machine = field(value, 'machine', 'record', source)
  if (!isRecord(machine)) throw invalid(source, 'machine', 'an object')
  const results = field(value, 'results', 'record', source)
  if (!Array.isArray(results)) throw invalid(source, 'results', 'an array')
  const jest: { -readonly [Key in Cache]?: { medianMs: number; version: string; ok: boolean } } = {}
  const duplicates: Cache[] = []
  results.forEach((entry: unknown, index) => {
    const path = `results[${index}]`
    if (!isRecord(entry)) throw invalid(source, path, 'an object')
    const subject = field(entry, 'subject', path, source)
    const wall = field(entry, 'wall', path, source)
    if (!isRecord(subject)) throw invalid(source, `${path}.subject`, 'an object')
    if (!isRecord(wall)) throw invalid(source, `${path}.wall`, 'an object')
    const medianMs = field(wall, 'medianMs', `${path}.wall`, source)
    if (!finite(medianMs) || medianMs <= 0) {
      throw invalid(source, `${path}.wall.medianMs`, 'a positive number')
    }
    if (entry.benchId !== SUITE || subject.runner !== 'jest') return
    const cache = member(entry, 'cache', CACHES, path, source)
    if (jest[cache] !== undefined) duplicates.push(cache)
    jest[cache] = {
      medianMs,
      version: text(subject, 'version', `${path}.subject`, source),
      ok: entry.ok === true,
    }
  })
  return {
    label,
    date,
    sha: text(ref, 'sha', 'ref', source),
    machineId: text(machine, 'id', 'machine', source),
    cpuModel: text(machine, 'cpuModel', 'machine', source),
    cpuCount: count(machine, 'cpuCount', 'machine', source),
    memoryMb: count(machine, 'memoryMb', 'machine', source),
    osRelease: text(machine, 'osRelease', 'machine', source),
    node: text(machine, 'node', 'machine', source),
    tuning: parseTuning(machine.tuning, source),
    jest,
    duplicates,
  }
}

/**
 * The three-day check's result.
 * @public
 */
export interface DaysVerdict {
  readonly ok: boolean
  /** What stops the records being compared, or what fails the bar. */
  readonly problems: readonly string[]
  /** The distinct UTC days, sorted. */
  readonly days: readonly string[]
  /** Per cache state: one line per record, then the mean. */
  readonly rows: readonly {
    readonly cache: Cache
    readonly source: string
    readonly day: string
    readonly medianMs: number
    readonly deviation: number
  }[]
}

const day = (date: string): string => new Date(date).toISOString().slice(0, 10)

// The per-record rules of what may be compared, then the cross-record ones. A record is never
// dropped: one that can't be compared is a problem that fails the check.
function comparable(inputs: readonly DayInput[]): string[] {
  const problems: string[] = []
  for (const { source, record } of inputs) {
    if (record.label !== 'pinned') {
      problems.push(`${source} is labelled ${record.label}; only pinned records are compared`)
      continue
    }
    if (record.tuning === undefined) {
      problems.push(`${source} has no tuning: it was not read on a pinned machine`)
      continue
    }
    for (const condition of tuningConditions(record.tuning)) {
      if (!condition.ok) problems.push(`${source}: ${condition.id}: ${condition.detail}`)
    }
  }
  const same = (what: string, read: (record: DayRecord) => string | undefined): void => {
    const values = new Set(inputs.flatMap((entry) => read(entry.record) ?? []))
    if (values.size > 1) {
      problems.push(`the records disagree on the ${what}: ${[...values].join(' and ')}`)
    }
  }
  same('machine id', (record) => record.machineId)
  same('CPU model', (record) => record.cpuModel)
  same('CPU count', (record) => String(record.cpuCount))
  same('memory', (record) => `${record.memoryMb} MB`)
  same('kernel', (record) => record.osRelease)
  same('commit', (record) => record.sha)
  same('Node version', (record) => record.node)
  same('pinned cores', (record) => record.tuning?.pinnedCores)
  same('Jest version', (record) => record.jest.warm?.version ?? record.jest.cold?.version)
  return problems
}

/**
 * T12.14's check: Jest's median on app-500, warm and cold, in saved `pinned` records from at least
 * 3 different UTC days, must each be within 2% of the mean of all the records' medians. Every
 * record counts (two on one day are two samples, never one picked); one that can't be compared
 * (wrong label, an untuned machine, another machine, Node or Jest) or has no Jest app-500 result is
 * a problem that fails the check.
 * @public
 */
export function evaluateDays(inputs: readonly DayInput[]): DaysVerdict {
  const problems: string[] = []
  if (inputs.length === 0) problems.push('no records were given')
  problems.push(...comparable(inputs))
  const days = [...new Set(inputs.map(({ record }) => day(record.date)))].sort()
  if (inputs.length > 0 && days.length < PINNED_DAYS_MIN) {
    problems.push(
      `the records cover ${days.length} different days (${days.join(', ')}); the check needs at least ${PINNED_DAYS_MIN} different days`,
    )
  }
  const rows: DaysVerdict['rows'][number][] = []
  for (const cache of CACHES) {
    const samples = inputs.flatMap(({ source, record }) => {
      const found = record.jest[cache]
      if (found === undefined) {
        problems.push(`${source} has no Jest app-500 ${cache} result`)
        return []
      }
      if (record.duplicates.includes(cache)) {
        problems.push(`${source} has more than one Jest app-500 ${cache} result, so none is picked`)
        return []
      }
      if (!found.ok) {
        problems.push(
          `${source}: Jest's app-500 ${cache} run did not pass (ok is not true), so its median is not counted`,
        )
        return []
      }
      return [{ cache, source, day: day(record.date), medianMs: found.medianMs }]
    })
    if (samples.length === 0) continue
    const average = mean(samples.map((sample) => sample.medianMs))
    for (const sample of samples) {
      const deviation = (sample.medianMs - average) / average
      rows.push({ ...sample, deviation })
      if (overLimit(sample.medianMs, average)) {
        problems.push(
          `${sample.source} (${sample.day}) Jest ${cache} median ${sample.medianMs} ms is ${percent(deviation)} from the mean of ${average.toFixed(1)} ms: over the ${PINNED_DAYS_MAX_SPREAD * 100}% limit`,
        )
      }
    }
  }
  return { ok: problems.length === 0, problems, days, rows }
}

// Over the limit at exactly 2%: the comparison is on the medians, with a relative slack far under
// anything a median can show, so a deviation that is 2% in decimal but a hair over in binary passes.
function overLimit(median: number, average: number): boolean {
  return Math.abs(median - average) > PINNED_DAYS_MAX_SPREAD * average * (1 + 1e-9)
}

// A signed percentage to three decimals, with more for a failure that would print as the limit
// itself, so a line that says it is over never shows 2.000%.
function percent(deviation: number): string {
  const limit = PINNED_DAYS_MAX_SPREAD * 100
  let text = (deviation * 100).toFixed(3)
  for (
    let digits = 4;
    Math.abs(deviation * 100) > limit && Math.abs(Number(text)) <= limit && digits <= 12;
    digits++
  ) {
    text = (deviation * 100).toFixed(digits)
  }
  return `${deviation > 0 ? '+' : ''}${text}%`
}

/**
 * The verdict as lines: each record's median and distance from the mean, then PASS or FAIL with
 * the problems.
 * @public
 */
export function formatDays(verdict: DaysVerdict): string[] {
  const lines = [
    `T12.14 Jest app-500, ${verdict.days.length} days (${verdict.days.join(', ')}), limit +/-${PINNED_DAYS_MAX_SPREAD * 100}% of the mean`,
    ...verdict.rows.map(
      (row) =>
        `  ${row.cache.padEnd(4)} ${row.day} ${row.source}: ${row.medianMs} ms (${percent(row.deviation)})`,
    ),
  ]
  lines.push(verdict.ok ? 'PASS' : 'FAIL')
  for (const problem of verdict.problems) lines.push(`  - ${problem}`)
  return lines
}
