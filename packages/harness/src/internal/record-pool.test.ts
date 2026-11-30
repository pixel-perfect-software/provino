import { describe, expect, test } from 'provino'
import { runPool, runRecordings } from './record-pool.ts'

/** Lets every task that can run, run: a turn of the event loop, not a wait. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('runPool', () => {
  test('runs at most the limit at once and gives the outcomes in item order', async () => {
    const gates = [0, 1, 2, 3].map(() => Promise.withResolvers<void>())
    const started: number[] = []
    let running = 0
    let peak = 0
    const done = runPool([0, 1, 2, 3], 2, async (item) => {
      started.push(item)
      peak = Math.max(peak, ++running)
      await gates[item]?.promise
      running--
      return item * 10
    })
    await turn()
    expect(started).toEqual([0, 1])
    gates[1]?.resolve()
    await turn()
    expect(started).toEqual([0, 1, 2])
    for (const gate of gates) gate.resolve()
    const outcomes = await done
    expect(outcomes.map((outcome) => (outcome.status === 'done' ? outcome.value : -1))).toEqual([
      0, 10, 20, 30,
    ])
    expect(peak).toBe(2)
  })

  test('after a failure it starts nothing new and waits for what is running', async () => {
    const slow = Promise.withResolvers<void>()
    const started: number[] = []
    let slowEnded = false
    const done = runPool([0, 1, 2, 3], 2, async (item) => {
      started.push(item)
      if (item === 0) {
        await slow.promise
        slowEnded = true
        return item
      }
      throw new Error('one failed')
    })
    await turn()
    let settled = false
    void done.then(() => {
      settled = true
    })
    await turn()
    expect(settled).toBe(false)
    slow.resolve()
    const outcomes = await done
    expect(slowEnded).toBe(true)
    expect(started).toEqual([0, 1])
    expect(outcomes.map((outcome) => outcome.status)).toEqual([
      'done',
      'failed',
      'skipped',
      'skipped',
    ])
  })
})

describe('runRecordings', () => {
  const jobs = (serial: readonly number[], count: number) =>
    Array.from({ length: count }, (_, item) => ({ item, serial: serial.includes(item) }))

  test('runs the serial ones first and alone, then the rest, and reports in item order', async () => {
    const log: string[] = []
    let running = 0
    const aloneWhile: number[] = []
    const reported: number[] = []
    const result = await runRecordings(
      jobs([3, 1], 6),
      3,
      async (item) => {
        log.push(`start ${item}`)
        running++
        if (item === 3 || item === 1) aloneWhile.push(running)
        await turn()
        // Later items finish first among the pooled ones.
        if (item < 4) await turn()
        running--
        return item
      },
      (value) => reported.push(value),
    )
    expect(log.slice(0, 2)).toEqual(['start 1', 'start 3'])
    expect(aloneWhile).toEqual([1, 1])
    expect(reported).toEqual([0, 1, 2, 3, 4, 5])
    expect(result).toEqual({ serial: 2, pooled: 4 })
  })

  test('concurrency 1 runs in item order, serial or not', async () => {
    const log: number[] = []
    await runRecordings(
      jobs([2], 4),
      1,
      async (item) => void log.push(item),
      () => undefined,
    )
    expect(log).toEqual([0, 1, 2, 3])
  })

  test('never has more than the limit running', async () => {
    let running = 0
    let peak = 0
    await runRecordings(
      jobs([], 9),
      4,
      async () => {
        peak = Math.max(peak, ++running)
        await turn()
        running--
      },
      () => undefined,
    )
    expect(peak).toBe(4)
  })

  test('a failure is returned after the running ones end, and what finished (item 2 was in flight) is reported', async () => {
    const reported: number[] = []
    const result = await runRecordings(
      jobs([], 6),
      2,
      async (item) => {
        await turn()
        if (item === 1) throw new Error('boom')
        return item
      },
      (value) => reported.push(value),
    )
    expect(reported).toEqual([0, 2])
    expect(result.error?.error).toEqual(new Error('boom'))
  })
})
