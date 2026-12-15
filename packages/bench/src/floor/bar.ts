// The bar a corpus suite is held to once its floor is known, and the floor as the verdict reads it
// from a record. Pure.
import type { BenchFloor, BenchFloorReading, BenchRecord } from '@provino/types'

// The kill criterion's limit is relaxed only to "no slower than Jest", never past it.
const FLOOR_MAX_RATIO = 1.0

function usable(value: number): boolean {
  return Number.isFinite(value) && value >= 0
}

/**
 * The bar a suite is held to: the kill criterion's `limit`, or 1.00 ("no slower than Jest") when
 * the suite's floor, over Jest's CI upper bound, is above `limit` (strictly: at the limit keeps it).
 * It never returns a limit below the criterion's. Without a usable floor and Jest bound it returns
 * the criterion's. A floor above Jest's whole wall (`overCount`) is not used either: a file can't
 * wait longer than the run it is in, so that floor is an over-count.
 * @public
 */
export function chooseBar(
  limit: number,
  floorMs: number | undefined,
  jestCiHighMs: number | undefined,
): {
  readonly limit: number
  readonly bar: 'd5' | 'floor'
  readonly floorRatio?: number
  readonly overCount?: true
} {
  if (
    floorMs === undefined ||
    jestCiHighMs === undefined ||
    !usable(floorMs) ||
    !usable(jestCiHighMs) ||
    jestCiHighMs === 0
  ) {
    return { limit, bar: 'd5' }
  }
  const floorRatio = floorMs / jestCiHighMs
  if (floorMs > jestCiHighMs) return { limit, bar: 'd5', floorRatio, overCount: true }
  return floorRatio > limit
    ? { limit: Math.max(limit, FLOOR_MAX_RATIO), bar: 'floor', floorRatio }
    : { limit, bar: 'd5', floorRatio }
}

/**
 * A corpus suite's floor as the verdict read it: the smaller of the two runners' readings (the
 * `basis`), or why there is none.
 * @public
 */
export type SuiteFloorRead =
  | {
      readonly floorMs: number
      readonly slots: number
      /** The runners' readings, in the order they were recorded. */
      readonly readings: readonly [BenchFloorReading, BenchFloorReading]
      /** The smaller reading, which `floorMs` is. */
      readonly basis: BenchFloorReading
    }
  | { readonly problem: string }

/**
 * The suite's floor from `record.floors`: exactly one entry with a good reading from each of two
 * runners, or the reason there is none.
 * @internal
 */
export function suiteFloor(record: BenchRecord, suite: string): SuiteFloorRead {
  const entries = (record.floors ?? []).filter((floor: BenchFloor) => floor.benchId === suite)
  const [entry] = entries
  if (entry === undefined) return { problem: 'no floor was recorded' }
  if (entries.length > 1) return { problem: 'the floor was recorded more than once' }
  const [first, second, ...more] = entry.readings
  if (
    first === undefined ||
    second === undefined ||
    more.length > 0 ||
    first.runner === second.runner
  ) {
    return { problem: 'a floor needs one reading from each of two runners' }
  }
  const readings = [first, second] as const
  for (const reading of readings) {
    if (!reading.ok) {
      return {
        problem: `the ${reading.runner} reading failed${reading.problem === undefined ? '' : ` (${reading.problem})`}`,
      }
    }
    if (!usable(reading.floorMs)) {
      return { problem: `the ${reading.runner} reading is not a usable number` }
    }
  }
  const basis = second.floorMs < first.floorMs ? second : first
  return { floorMs: basis.floorMs, slots: entry.slots, readings, basis }
}
