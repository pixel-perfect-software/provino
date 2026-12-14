// Worker sizing (D301): the pure rules for how many workers a run starts, from this machine's history.
import { describe, expect, it } from 'provino'
import {
  initialWorkers,
  insertSorted,
  isMs,
  keyStartCost,
  keyStartCostSamples,
  median,
  medianSorted,
  msUntilOutgrown,
  outgrown,
  plannedPerKey,
  plannedWorkers,
  predictedMsOf,
  predictedWork,
  settledStartCost,
  shouldStartAnother,
  startCostSample,
} from './sizing.ts'

describe('plannedWorkers', () => {
  const cases: readonly {
    readonly name: string
    readonly total: number
    readonly longest: number
    readonly startCost: number
    readonly maxWorkers: number
    readonly expected: number | undefined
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
    {
      name: 'no work predicted: nothing to plan from, the pool ramps',
      total: 0,
      longest: 0,
      startCost: 500,
      maxWorkers: 8,
      expected: undefined,
    },
    {
      name: 'a total that overflowed: nothing to plan from, the pool ramps',
      total: Number.POSITIVE_INFINITY,
      longest: 640,
      startCost: 500,
      maxWorkers: 8,
      expected: undefined,
    },
    {
      name: 'a longest that is not a number: nothing to plan from, the pool ramps',
      total: 1000,
      longest: Number.NaN,
      startCost: 500,
      maxWorkers: 8,
      expected: undefined,
    },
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

describe('plannedPerKey', () => {
  it('plans each worker key from its own files and its own start cost', () => {
    const files = [
      ...Array.from({ length: 10 }, () => ({ keyId: 'cheap', predictedMs: 1000 })),
      ...Array.from({ length: 10 }, () => ({ keyId: 'dear', predictedMs: 1000 })),
    ]
    const costs: Record<string, number> = { cheap: 0, dear: 500_000 }
    const plans = plannedPerKey(files, (keyId) => costs[keyId], 8)
    // Ten seconds of work each: free starts pay off up to the cap, a start of minutes never does.
    expect(plans.get('cheap')).toBe(8)
    expect(plans.get('dear')).toBe(1)
  })

  it('leaves out a key with no start cost or no usable history: those ramp', () => {
    const plans = plannedPerKey(
      [
        { keyId: 'unknown', predictedMs: 100 },
        { keyId: 'fresh', predictedMs: undefined },
        { keyId: 'known', predictedMs: 100 },
      ],
      (keyId) => (keyId === 'unknown' ? undefined : 500),
      4,
    )
    expect([...plans.keys()]).toEqual(['known'])
  })
})

describe('shouldStartAnother', () => {
  it('starts one when the backlog per live worker beats the start cost', () => {
    expect(shouldStartAnother({ live: 2, backlogMs: 3000, startCostMs: 500 })).toBe(true)
  })
  it('does not start when the backlog per worker is at most the start cost', () => {
    expect(shouldStartAnother({ live: 2, backlogMs: 1000, startCostMs: 500 })).toBe(false)
    expect(shouldStartAnother({ live: 2, backlogMs: 1001, startCostMs: 500 })).toBe(true)
  })
  it('starts with no live worker, whatever the backlog', () => {
    expect(shouldStartAnother({ live: 0, backlogMs: 0, startCostMs: 500 })).toBe(true)
  })
  it('does not start on an unknown start cost', () => {
    expect(
      shouldStartAnother({ live: 2, backlogMs: 1e9, startCostMs: Number.POSITIVE_INFINITY }),
    ).toBe(false)
  })
})

describe('outgrown and msUntilOutgrown', () => {
  it('a start cost that holds the cold start is not outgrown by workers on their first files', () => {
    // Ready in 75 ms, ~750 ms of cold start on each first file, warm files 6 ms: S is about 825.
    const firstFiles = [
      { elapsedMs: 700, expectedMs: 6 },
      { elapsedMs: 300, expectedMs: undefined },
    ]
    expect(outgrown(firstFiles, 825)).toBe(false)
    // Files that wait on each other: past S, the stall is caught.
    expect(outgrown([{ elapsedMs: 900, expectedMs: undefined }], 825)).toBe(true)
  })

  it('is true once every busy worker has been on its file longer than the start cost', () => {
    const busy = [
      { elapsedMs: 400, expectedMs: undefined },
      { elapsedMs: 301, expectedMs: undefined },
    ]
    expect(outgrown(busy, 300)).toBe(true)
    expect(outgrown([...busy, { elapsedMs: 300, expectedMs: undefined }], 300)).toBe(false)
  })
  it('is true once one file has run past its predicted time by more than the start cost', () => {
    const busy = [
      { elapsedMs: 10, expectedMs: undefined },
      { elapsedMs: 1000, expectedMs: 600 },
    ]
    expect(outgrown(busy, 300)).toBe(true)
    expect(outgrown([busy[0] as (typeof busy)[0], { elapsedMs: 900, expectedMs: 600 }], 300)).toBe(
      false,
    )
  })
  it('is false with no busy worker or an unknown start cost', () => {
    expect(outgrown([], 300)).toBe(false)
    expect(outgrown([{ elapsedMs: 1e9, expectedMs: 1 }], Number.POSITIVE_INFINITY)).toBe(false)
  })
  it('says how long until it holds, just past the moment', () => {
    // The newest file is 100 ms in: every worker passes 300 ms 201 ms from now.
    expect(
      msUntilOutgrown(
        [
          { elapsedMs: 500, expectedMs: undefined },
          { elapsedMs: 100, expectedMs: undefined },
        ],
        300,
      ),
    ).toBe(201)
    // A file predicted at 50 ms and 100 ms in runs 300 ms over it 251 ms from now; sooner wins.
    expect(
      msUntilOutgrown(
        [
          { elapsedMs: 0, expectedMs: undefined },
          { elapsedMs: 100, expectedMs: 50 },
        ],
        300,
      ),
    ).toBe(251)
    expect(msUntilOutgrown([], 300)).toBeUndefined()
    expect(msUntilOutgrown([{ elapsedMs: 1, expectedMs: undefined }], Number.NaN)).toBeUndefined()
  })
})

describe('start costs', () => {
  it('a sample is spawn to ready plus how far the first file ran over the baseline', () => {
    expect(startCostSample(100, 50, 10)).toBe(140)
    expect(startCostSample(100, 5, 10)).toBe(100)
    expect(startCostSample(100, 50, undefined)).toBe(100)
  })
  it('a key costs the median of its whole samples, else the recorded one, else its ready ones, else is unknown', () => {
    expect(keyStartCost({ whole: [100, 200, 900], ready: [1] })).toBe(200)
    expect(keyStartCost({ whole: [100, 200, 900], ready: [1] }, 5000)).toBe(200)
    expect(keyStartCost({ whole: [], ready: [40, 60] })).toBe(50)
    expect(keyStartCost({ whole: [], ready: [] })).toBeUndefined()
  })
  it('a recorded cost, which holds the cold start, outranks spawn to ready alone', () => {
    // While this run's first samples are held, spawn to ready (75) would leave out the ~750 ms a
    // worker's first file spends warming up.
    expect(keyStartCost({ whole: [], ready: [75] }, 899)).toBe(899)
    expect(keyStartCost({ whole: [], ready: [75] }, Number.NaN)).toBe(75)
  })
})

describe('keyStartCostSamples', () => {
  it('measures a first file against the key’s median warm file, not its own prediction', () => {
    const samples = keyStartCostSamples<string>()
    for (const ms of [5, 6, 7]) expect(samples.other(ms)).toEqual([])
    // Ready in 75 ms, the first file took 830 where a warm one takes 6: about 899 ms to start a
    // worker. The file's own prediction (here its inflated history, 830) is ignored.
    expect(samples.first({ readyMs: 75, fileMs: 830, expectedMs: 830, tag: 'a' })).toEqual([
      { ms: 899, tag: 'a' },
    ])
    expect(samples.held).toBe(0)
  })
  it('holds a sample until a warm file of the key ends, then measures it against that median', () => {
    const samples = keyStartCostSamples<string>()
    expect(samples.first({ readyMs: 75, fileMs: 830, expectedMs: undefined, tag: 'a' })).toEqual([])
    expect(samples.first({ readyMs: 80, fileMs: 700, expectedMs: 6, tag: 'b' })).toEqual([])
    expect(samples.held).toBe(2)
    expect(samples.other(6)).toEqual([
      { ms: 899, tag: 'a' },
      { ms: 774, tag: 'b' },
    ])
    expect(samples.held).toBe(0)
    expect(samples.other(8)).toEqual([])
  })
  it('settles what is still held with the file’s prediction, else the whole first file', () => {
    const samples = keyStartCostSamples<string>()
    samples.first({ readyMs: 75, fileMs: 830, expectedMs: 30, tag: 'predicted' })
    samples.first({ readyMs: 75, fileMs: 830, expectedMs: undefined, tag: 'unknown' })
    expect(samples.settle()).toEqual([
      { ms: 875, tag: 'predicted' },
      { ms: 905, tag: 'unknown' },
    ])
    expect(samples.held).toBe(0)
    expect(samples.settle()).toEqual([])
    expect(settledStartCost({ readyMs: 10, fileMs: 5, expectedMs: 20 })).toBe(10)
  })
})

describe('predictedMsOf', () => {
  const history = { durationMs: 830, failed: false, tests: 3, at: 1 }
  it('is a whole, warm history’s time', () => {
    expect(predictedMsOf(history, 50)).toBe(830)
  })
  it('falls back to the timings file, else none, for a partial, failed or first-file history', () => {
    for (const mark of [{ partial: true }, { failed: true }, { first: true }]) {
      expect(predictedMsOf({ ...history, ...mark }, 50)).toBe(50)
      expect(predictedMsOf({ ...history, ...mark }, undefined)).toBeUndefined()
    }
    expect(predictedMsOf(undefined, undefined)).toBeUndefined()
  })
  it('counts a first-file history as the key’s median in T and L', () => {
    const warm = { ...history, durationMs: 6 }
    const histories = [
      { ...history, first: true },
      { ...history, durationMs: 750, first: true },
      warm,
      { ...warm, durationMs: 4 },
      { ...warm, durationMs: 8 },
    ]
    const work = predictedWork(histories.map((h) => predictedMsOf(h, undefined)))
    expect(work).toEqual({ total: 30, longest: 8 })
  })
})

describe('sorted lists', () => {
  it('insertSorted keeps a list in order, equal values after the ones already there', () => {
    const list: number[] = []
    for (const value of [5, 1, 3, 3, 9, 0]) insertSorted(list, value)
    expect(list).toEqual([0, 1, 3, 3, 5, 9])
  })
  it('medianSorted reads the middle, or the mean of the two middles; none for an empty list', () => {
    expect(medianSorted([1, 2, 9])).toBe(2)
    expect(medianSorted([1, 2, 4, 9])).toBe(3)
    expect(medianSorted([])).toBeUndefined()
  })
  it('median sorts a copy first and leaves its input as it was', () => {
    const values = [9, 1, 4, 2]
    expect(median(values)).toBe(3)
    expect(values).toEqual([9, 1, 4, 2])
    expect(median([])).toBeUndefined()
  })
  it('isMs is a finite number of at least zero', () => {
    expect([0, 1.5, 1e9].every(isMs)).toBe(true)
    expect([-1, Number.NaN, Number.POSITIVE_INFINITY, '1', undefined].some(isMs)).toBe(false)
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
