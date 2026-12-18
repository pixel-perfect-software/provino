// Worker sizing (D301): the pure rules for how many workers a run starts, from this machine's history.
import { describe, expect, it } from 'provino'
import {
  busyWorkers,
  coldStartSample,
  firstFileCostMs,
  initialWorkers,
  insertSorted,
  isMs,
  keyStartCostMs,
  learnsColdStart,
  median,
  medianSorted,
  msUntilOutgrown,
  nextHistory,
  orderTime,
  outgrown,
  pairsColdStart,
  plannedPerKey,
  plannedWorkers,
  predictedTime,
  predictedWork,
  shouldStartAnother,
  startCostOfSamples,
  startDecision,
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
  it('is min(files, maxWorkers) for a cold start', () => {
    expect(initialWorkers(40, 11, false)).toBe(11)
    expect(initialWorkers(3, 11, false)).toBe(3)
    expect(initialWorkers(1, 11, false)).toBe(1)
    expect(initialWorkers(5, 1, false)).toBe(1)
    expect(initialWorkers(5, 0, false)).toBe(0)
    expect(initialWorkers(0, 4, false)).toBe(0)
  })

  it('is min(files, 2, maxWorkers) for a session’s ramp', () => {
    expect(initialWorkers(79, 11, true)).toBe(2)
    expect(initialWorkers(1, 11, true)).toBe(1)
    expect(initialWorkers(5, 1, true)).toBe(1)
    expect(initialWorkers(0, 4, true)).toBe(0)
  })
})

describe('firstFileCostMs', () => {
  it('is the recorded cold start, else the spawn to ready, else none', () => {
    expect(firstFileCostMs({ readyMs: 100, coldMs: 40 })).toBe(40)
    expect(firstFileCostMs({ readyMs: 100, coldMs: 0 })).toBe(0)
    expect(firstFileCostMs({ readyMs: 100 })).toBe(100)
    expect(firstFileCostMs(undefined)).toBe(undefined)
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

describe('paired start costs', () => {
  it('a cold start is a first file over that same file warm time, and none without a warm time', () => {
    expect(coldStartSample(740, 40)).toBe(700)
    expect(coldStartSample(30, 40)).toBe(0)
    expect(coldStartSample(740, undefined)).toBe(undefined)
    expect(coldStartSample(undefined, 40)).toBe(undefined)
  })

  it('predicts a first file with its cold start before it counts as outgrown', () => {
    expect(outgrown([{ elapsedMs: 900, expectedMs: 6, coldMs: 700 }], 850)).toBe(false)
    expect(outgrown([{ elapsedMs: 1556, expectedMs: 6, coldMs: 700 }], 850)).toBe(false)
    expect(outgrown([{ elapsedMs: 1557, expectedMs: 6, coldMs: 700 }], 850)).toBe(true)
    expect(msUntilOutgrown([{ elapsedMs: 0, expectedMs: 20, coldMs: 300 }], 450)).toBe(771)
  })

  it('counts a worker as busy past a start by its predicted time left, not its time so far', () => {
    // A long file just sent: a new worker is ready long before it is free.
    expect(outgrown([{ elapsedMs: 10, expectedMs: 8000 }], 150)).toBe(true)
    // A first file whose cold start is still ahead of it.
    expect(outgrown([{ elapsedMs: 10, expectedMs: 6, coldMs: 700 }], 150)).toBe(true)
    // One worker about to be free holds the others off, for good.
    const busy = [
      { elapsedMs: 10, expectedMs: 8000 },
      { elapsedMs: 10, expectedMs: 100 },
    ]
    expect(outgrown(busy, 150)).toBe(false)
    expect(msUntilOutgrown(busy, 150)).toBe(241)
    // A file with no predicted time counts by how long it has run.
    expect(outgrown([{ elapsedMs: 151, expectedMs: undefined }], 150)).toBe(true)
    expect(msUntilOutgrown([{ elapsedMs: 100, expectedMs: undefined }], 150)).toBe(51)
  })

  it('reads S as the ready median plus the cold one, the run before the record', () => {
    expect(keyStartCostMs({ readyMs: 1, coldMs: 50 }, { ready: [100, 200, 300], cold: [] })).toBe(
      250,
    )
    expect(keyStartCostMs({ readyMs: 150 }, { ready: [], cold: [700] })).toBe(850)
    expect(keyStartCostMs({ readyMs: 150 })).toBe(150)
    expect(keyStartCostMs({ readyMs: 150, coldMs: 700 })).toBe(850)
    expect(keyStartCostMs(undefined, { ready: [], cold: [700] })).toBe(undefined)
  })

  it('is learning a cold start while none is learned and a passing file has a warm time', () => {
    const warm = { durationMs: 40, failed: false, tests: 1, at: 0, warmMs: 40 }
    expect(learnsColdStart([{ history: warm, coldStartMs: null }])).toBe(true)
    expect(learnsColdStart([{ history: warm, coldStartMs: 700 }])).toBe(false)
    expect(learnsColdStart([{ history: warm }])).toBe(false)
    expect(learnsColdStart([{ history: { ...warm, failed: true }, coldStartMs: null }])).toBe(false)
    const cold = { durationMs: 740, failed: false, tests: 1, at: 0 }
    expect(learnsColdStart([{ history: cold, coldStartMs: null }])).toBe(false)
  })

  it('plans one worker more for a key still learning its cold start, within the cap', () => {
    const files = [
      { keyId: 'a', predictedMs: 4000 },
      { keyId: 'a', predictedMs: 4000 },
      { keyId: 'b', predictedMs: 4000 },
      { keyId: 'b', predictedMs: 4000 },
    ]
    expect(plannedPerKey(files, () => 100, 8, new Set(['a']))).toEqual(
      new Map([
        ['a', 3],
        ['b', 2],
      ]),
    )
    expect(plannedPerKey(files, () => 100, 2, new Set(['a', 'b']))).toEqual(
      new Map([
        ['a', 2],
        ['b', 2],
      ]),
    )
  })

  it('predicts a file from its warm time, not a last duration that held a cold start', () => {
    const at = { failed: false, tests: 1, at: 0 }
    expect(predictedTime({ ...at, durationMs: 706, warmMs: 6 }, undefined)).toBe(6)
    expect(predictedTime({ ...at, durationMs: 4, warmMs: 6 }, undefined)).toBe(4)
    expect(predictedTime({ ...at, durationMs: 706 }, 9)).toBe(706)
    // No warm time: the duration may be a first file's, so the key's cost comes off it.
    expect(predictedTime({ ...at, durationMs: 150 }, 9, 100)).toBe(50)
    expect(predictedTime({ ...at, durationMs: 50 }, 9, 100)).toBe(0)
    expect(predictedTime({ ...at, durationMs: 706, warmMs: 6 }, undefined, 100)).toBe(6)
    expect(predictedTime(undefined, 9, 100)).toBe(9)
    expect(predictedTime({ ...at, failed: true, durationMs: 706, warmMs: 6 }, undefined)).toBe(6)
    expect(predictedTime({ ...at, failed: true, durationMs: 706 }, 9)).toBe(9)
    expect(predictedTime(undefined, undefined)).toBe(undefined)
  })

  it('orders a file by its warm time, else by its duration less its key cold start', () => {
    const at = { failed: false, tests: 1, at: 0 }
    expect(orderTime({ ...at, durationMs: 706, warmMs: 6 }, 700)).toBe(6)
    expect(orderTime({ ...at, durationMs: 706 }, 700)).toBe(6)
    expect(orderTime({ ...at, durationMs: 706 }, null)).toBe(706)
    expect(orderTime({ ...at, durationMs: 50 }, 700)).toBe(0)
  })

  it('keeps the earlier warm time when the run gives none', () => {
    const previous = { durationMs: 40, failed: false, tests: 1, at: 0, warmMs: 40 }
    const next = { durationMs: 740, failed: false, tests: 1, at: 1, partial: false }
    expect(nextHistory(previous, { ...next, wholeWarm: false })).toEqual({
      durationMs: 740,
      failed: false,
      tests: 1,
      at: 1,
      warmMs: 40,
    })
    expect(nextHistory(previous, { ...next, wholeWarm: true }).warmMs).toBe(740)
    expect(nextHistory(undefined, { ...next, partial: true, wholeWarm: false })).toEqual({
      durationMs: 740,
      failed: false,
      tests: 1,
      at: 1,
      partial: true,
    })
  })
})

describe('startDecision', () => {
  const base = {
    live: 2,
    starting: 0,
    waiting: 5,
    planned: undefined,
    maxWorkers: 8,
    busy: [],
    warmLongestMs: 0,
    medianFileMs: undefined,
    startCostMs: 100,
    ramp: true,
    others: 0,
  }

  it('starts one for a key with none, and up to the plan or the ramp start', () => {
    expect(startDecision({ ...base, live: 0 })).toEqual({ start: true })
    expect(startDecision({ ...base, live: 1 })).toEqual({ start: true })
    expect(startDecision({ ...base, planned: 3 })).toEqual({ start: true })
    expect(startDecision({ ...base, startCostMs: 1000 })).toEqual({
      start: false,
      recheckInMs: undefined,
    })
  })

  it('a cold start takes the cap, less a slot for each other key with no worker', () => {
    const cold = { ...base, ramp: false, live: 2, waiting: 18 }
    expect(startDecision({ ...cold, startCostMs: 1000 })).toEqual({ start: true })
    const nearCap = { ...cold, live: 7, startCostMs: 1000 }
    expect(startDecision(nearCap)).toEqual({ start: true })
    expect(startDecision({ ...nearCap, others: 1 })).toEqual({ start: false })
    expect(startDecision({ ...cold, live: 6, others: 1, startCostMs: 1000 })).toEqual({
      start: true,
    })
    // Never below 1, and a key with none alive or starting starts one whatever the others.
    expect(startDecision({ ...cold, live: 1, others: 9, startCostMs: 1000 })).toEqual({
      start: false,
    })
    expect(startDecision({ ...cold, live: 0, starting: 0, others: 9 })).toEqual({ start: true })
  })

  it('a cold start leaves the slots for other keys alone when it would grow', () => {
    const grown = { ...base, ramp: false, live: 7, waiting: 40, medianFileMs: 500 }
    expect(startDecision(grown)).toEqual({ start: true })
    expect(startDecision({ ...grown, others: 1 })).toEqual({ start: false })
  })

  it('holds without touching the re-check while one of the key is starting', () => {
    expect(startDecision({ ...base, live: 1, starting: 1 })).toEqual({ start: false })
  })

  it('ramps on the backlog, grows on outgrown workers, and otherwise sets the re-check', () => {
    expect(startDecision({ ...base, medianFileMs: 50 })).toEqual({ start: true })
    expect(
      startDecision({
        ...base,
        planned: 2,
        busy: [
          { elapsedMs: 101, expectedMs: undefined },
          { elapsedMs: 150, expectedMs: undefined },
        ],
      }),
    ).toEqual({ start: true })
    expect(
      startDecision({ ...base, planned: 2, busy: [{ elapsedMs: 10, expectedMs: undefined }] }),
    ).toEqual({ start: false, recheckInMs: 91 })
    expect(startDecision({ ...base, planned: 2 })).toEqual({ start: false, recheckInMs: undefined })
  })
})

describe('a first file with no prediction', () => {
  // S = R + C = 150 + 700. A first file with no predicted time has no cold start credited: it
  // counts by how long it has run, against S itself, so a new worker comes at S, not at S + C.
  it('outgrows its count once it has run longer than the start cost', () => {
    const at = (elapsedMs: number) => [{ elapsedMs, expectedMs: undefined, coldMs: 700 }]
    expect(outgrown(at(850), 850)).toBe(false)
    expect(outgrown(at(851), 850)).toBe(true)
  })
  it('sets its re-check for just past the start cost', () => {
    expect(msUntilOutgrown([{ elapsedMs: 0, expectedMs: undefined, coldMs: 700 }], 850)).toBe(851)
    expect(msUntilOutgrown([{ elapsedMs: 300, expectedMs: undefined, coldMs: 700 }], 850)).toBe(551)
  })
})

describe('busyWorkers', () => {
  it("lists a key's busy workers, a first file with a prediction carrying the cold start", () => {
    let asked = 0
    const { live, busy, warmLongestMs } = busyWorkers(
      [
        { busySince: undefined, expectedMs: undefined, readyMs: undefined },
        { busySince: 100, expectedMs: 20, readyMs: undefined },
        { busySince: 200, expectedMs: 6, readyMs: 150 },
        { busySince: 300, expectedMs: undefined, readyMs: 150 },
        { busySince: 400, expectedMs: 8, readyMs: 150 },
      ],
      1000,
      () => {
        asked++
        return 700
      },
    )
    expect(live).toBe(5)
    expect(busy).toEqual([
      { elapsedMs: 900, expectedMs: 20 },
      { elapsedMs: 800, expectedMs: 6, coldMs: 700 },
      { elapsedMs: 700, expectedMs: undefined },
      { elapsedMs: 600, expectedMs: 8, coldMs: 700 },
    ])
    expect(warmLongestMs).toBe(900)
    expect(asked).toBe(1)
  })
  it('asks no cold start when no first file has a prediction', () => {
    let asked = 0
    busyWorkers([{ busySince: 0, expectedMs: undefined, readyMs: 150 }], 10, () => {
      asked++
      return 700
    })
    expect(asked).toBe(0)
  })
})

describe('pairsColdStart and startCostOfSamples', () => {
  const history = { durationMs: 40, failed: false, tests: 1, at: 0, warmMs: 30 }
  it('pairs a passing file with a warm time while its key has learned no cold start', () => {
    expect(pairsColdStart({ history, coldStartMs: null })).toBe(true)
    expect(pairsColdStart({ history, coldStartMs: 700 })).toBe(false)
    expect(pairsColdStart({ history })).toBe(false)
    expect(pairsColdStart({ history: { ...history, failed: true }, coldStartMs: null })).toBe(false)
    const { warmMs: _, ...cold } = history
    expect(pairsColdStart({ history: cold, coldStartMs: null })).toBe(false)
  })
  it('reads a recorded start cost as the medians of its samples', () => {
    expect(startCostOfSamples([300, 100, 200], [])).toEqual({ readyMs: 200 })
    expect(startCostOfSamples([100], [700, 500])).toEqual({ readyMs: 100, coldMs: 600 })
    expect(startCostOfSamples([], [700])).toBe(undefined)
  })
})
