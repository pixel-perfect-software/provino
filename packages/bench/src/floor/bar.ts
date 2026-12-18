// A corpus suite's floor as the verdict reads it from a record, and its share of Jest's wall. Pure.
import type { BenchFloor, BenchFloorReading, BenchRecord } from '@provino/types'

function usable(value: number): boolean {
  return Number.isFinite(value) && value >= 0
}

/**
 * A suite's floor over Jest's CI upper bound of the wall, for the floor line, which is information
 * only and moves no bar. `overCount` is set when the floor is above Jest's whole wall: a file can't
 * wait longer than the run it is in, so that floor is an over-count. Without a usable floor and
 * Jest bound it returns `undefined`.
 * @public
 */
export function floorShare(
  floorMs: number | undefined,
  jestCiHighMs: number | undefined,
): { readonly floorRatio: number; readonly overCount?: true } | undefined {
  if (
    floorMs === undefined ||
    jestCiHighMs === undefined ||
    !usable(floorMs) ||
    !usable(jestCiHighMs) ||
    jestCiHighMs === 0
  ) {
    return undefined
  }
  const floorRatio = floorMs / jestCiHighMs
  return floorMs > jestCiHighMs ? { floorRatio, overCount: true } : { floorRatio }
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
