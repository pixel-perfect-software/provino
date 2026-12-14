import type { BenchFloor, BenchFloorReading } from '@provino/types'
import { describe, expect, it } from 'provino'
import { chooseBar, suiteFloor } from './bar.ts'

describe('chooseBar', () => {
  it("only ever returns the kill criterion's limit or 1.00, never below it", () => {
    const floors = [undefined, Number.NaN, -1, 0, 1, 49, 50, 51, 79, 80, 81, 100, 1000]
    const walls = [undefined, Number.NaN, 0, -5, 1, 100, 1000]
    for (const limit of [0.5, 0.8]) {
      for (const floor of floors) {
        for (const wall of walls) {
          const bar = chooseBar(limit, floor, wall)
          expect(bar.limit === limit || bar.limit === 1, `${limit} ${floor} ${wall}`).toBe(true)
          expect(bar.limit).toBeGreaterThanOrEqual(limit)
          if (bar.bar === 'floor') {
            expect(floor !== undefined && wall !== undefined && floor / wall > limit).toBe(true)
            // A floor above the whole run's wall is an over-count, never a reason to relax.
            expect(floor !== undefined && wall !== undefined && floor <= wall).toBe(true)
          }
        }
      }
    }
    expect(chooseBar(0.5, 70, 100)).toEqual({ limit: 1, bar: 'floor', floorRatio: 0.7 })
    expect(chooseBar(0.5, 50, 100)).toEqual({ limit: 0.5, bar: 'd5', floorRatio: 0.5 })
    expect(chooseBar(0.5, undefined, 100)).toEqual({ limit: 0.5, bar: 'd5' })
    expect(chooseBar(0.5, 100, 100)).toEqual({ limit: 1, bar: 'floor', floorRatio: 1 })
  })

  it("keeps the kill criterion's bar and says so when the floor is above Jest's whole wall", () => {
    // A file can't wait longer than the run it is in, so this floor is an over-count.
    expect(chooseBar(0.5, 101, 100)).toEqual({
      limit: 0.5,
      bar: 'd5',
      floorRatio: 1.01,
      overCount: true,
    })
  })
})

const reading = (runner: string, floorMs: number): BenchFloorReading => ({
  runner,
  version: '1.0.0',
  isolation: 'runner-default',
  ok: true,
  files: 1,
  floorMs,
  criticalPathMs: floorMs,
  workMs: floorMs,
  timersMs: floorMs,
  childrenMs: 0,
  droppedEvents: 0,
})

const floorOf = (readings: readonly BenchFloorReading[], benchId = 'swr'): BenchFloor => ({
  benchId,
  method: 'real-timers-and-children-in-band',
  slots: 4,
  readings,
})

const record = (floors: readonly BenchFloor[] | undefined) => ({ floors }) as never

describe('suiteFloor', () => {
  it('takes the smaller of two good readings, with that reading as its basis', () => {
    const read = suiteFloor(record([floorOf([reading('jest', 900), reading('p', 400)])]), 'swr')
    expect(read).toMatchObject({ floorMs: 400, slots: 4, basis: { runner: 'p' } })
  })

  it('says why there is no floor', () => {
    const problem = (floors: readonly BenchFloor[] | undefined) => {
      const read = suiteFloor(record(floors), 'swr')
      return 'problem' in read ? read.problem : undefined
    }
    expect(problem(undefined)).toBe('no floor was recorded')
    expect(problem([floorOf([reading('a', 1), reading('b', 1)]), floorOf([])])).toBe(
      'the floor was recorded more than once',
    )
    expect(problem([floorOf([reading('a', 1)])])).toBe(
      'a floor needs one reading from each of two runners',
    )
    expect(problem([floorOf([reading('a', 1), reading('a', 1)])])).toBe(
      'a floor needs one reading from each of two runners',
    )
    expect(problem([floorOf([reading('a', Number.NaN), reading('b', 1)])])).toBe(
      'the a reading is not a usable number',
    )
    expect(
      problem([
        floorOf([reading('a', 1), { ...reading('b', 1), ok: false, problem: 'timed out' }]),
      ]),
    ).toBe('the b reading failed (timed out)')
  })
})
