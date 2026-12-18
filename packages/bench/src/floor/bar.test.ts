import type { BenchFloor, BenchFloorReading } from '@provino/types'
import { describe, expect, it } from 'provino'
import { suiteFloor } from './bar.ts'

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
