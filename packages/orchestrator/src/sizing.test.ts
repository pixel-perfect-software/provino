// Worker sizing (D301): the pure rules for how many workers a run starts, from this machine's history.
import { describe, expect, it } from 'provino'
import { initialWorkers, plannedWorkers, predictedWork, shouldStartAnother } from './sizing.ts'

describe('plannedWorkers', () => {
  const cases: readonly {
    readonly name: string
    readonly total: number
    readonly longest: number
    readonly startCost: number
    readonly maxWorkers: number
    readonly expected: number
  }[] = [
    {
      name: 'a small single-project suite: two workers, the start cost eats the rest',
      total: 1000,
      longest: 640,
      startCost: 500,
      maxWorkers: 11,
      expected: 2,
    },
    {
      name: 'a long suite where every worker pays off: the cap',
      total: 110_000,
      longest: 900,
      startCost: 500,
      maxWorkers: 11,
      expected: 11,
    },
    {
      name: 'maxWorkers 1',
      total: 50_000,
      longest: 100,
      startCost: 500,
      maxWorkers: 1,
      expected: 1,
    },
    {
      name: 'equal walls: the smaller count',
      total: 4000,
      longest: 4000,
      startCost: 500,
      maxWorkers: 8,
      expected: 1,
    },
    {
      name: 'a gain under max(5%, 100 ms) is not worth a worker',
      total: 2000,
      longest: 100,
      startCost: 50_000,
      maxWorkers: 8,
      expected: 1,
    },
    {
      name: 'a free start: as many as help, within the tolerance',
      total: 8000,
      longest: 100,
      startCost: 0,
      maxWorkers: 8,
      expected: 8,
    },
    { name: 'no files', total: 0, longest: 0, startCost: 500, maxWorkers: 8, expected: 1 },
    {
      name: 'an unknown start cost sizes nothing: the cap',
      total: 1000,
      longest: 640,
      startCost: Number.NaN,
      maxWorkers: 8,
      expected: 8,
    },
  ]
  for (const c of cases) {
    it(c.name, () => {
      expect(
        plannedWorkers({
          total: c.total,
          longest: c.longest,
          startCost: c.startCost,
          maxWorkers: c.maxWorkers,
        }),
      ).toBe(c.expected)
    })
  }
})

describe('shouldStartAnother', () => {
  const base = {
    waiting: 3,
    idle: 0,
    starting: 0,
    live: 2,
    maxWorkers: 8,
    backlogMs: 3000,
    startCostMs: 500,
  }
  it('starts one when a file waits, nobody is idle or starting, and the backlog per worker beats the start cost', () => {
    expect(shouldStartAnother(base)).toBe(true)
  })
  it('does not start when no file waits', () => {
    expect(shouldStartAnother({ ...base, waiting: 0 })).toBe(false)
  })
  it('does not start while a worker is idle', () => {
    expect(shouldStartAnother({ ...base, idle: 1 })).toBe(false)
  })
  it('does not start while a worker is starting', () => {
    expect(shouldStartAnother({ ...base, starting: 1 })).toBe(false)
  })
  it('does not start at the cap', () => {
    expect(shouldStartAnother({ ...base, live: 8 })).toBe(false)
  })
  it('does not start when the backlog per worker is at most the start cost', () => {
    expect(shouldStartAnother({ ...base, backlogMs: 1000 })).toBe(false)
    expect(shouldStartAnother({ ...base, backlogMs: 1001 })).toBe(true)
  })
  it('starts with no live worker, whatever the backlog', () => {
    expect(shouldStartAnother({ ...base, live: 0, backlogMs: 0 })).toBe(true)
  })
})

describe('initialWorkers', () => {
  it('is min(files, 2, maxWorkers)', () => {
    expect(initialWorkers(79, 11)).toBe(2)
    expect(initialWorkers(1, 11)).toBe(1)
    expect(initialWorkers(5, 1)).toBe(1)
    expect(initialWorkers(0, 4)).toBe(0)
  })
})

describe('predictedWork', () => {
  it('sums the known durations and takes the longest', () => {
    expect(predictedWork([100, 300, 200])).toEqual({ total: 600, longest: 300 })
  })
  it('fills a file with no history with the median of the known ones', () => {
    expect(predictedWork([100, undefined, 300, 200])).toEqual({ total: 800, longest: 300 })
    expect(predictedWork([100, 300, undefined])).toEqual({ total: 600, longest: 300 })
  })
  it('is unusable with no history, or no files', () => {
    expect(predictedWork([undefined, undefined])).toBeUndefined()
    expect(predictedWork([])).toBeUndefined()
  })
  it('ignores a duration that is not a finite number of at least zero', () => {
    expect(predictedWork([100, Number.NaN, -5, 300])).toEqual({ total: 800, longest: 300 })
  })
})
