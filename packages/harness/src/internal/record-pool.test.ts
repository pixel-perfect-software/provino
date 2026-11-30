import { setImmediate as turn } from 'node:timers/promises'
import { describe, expect, test } from 'provino'
import { runRecordings } from './record-pool.ts'

const jobs = (serial: readonly number[], count: number) =>
  Array.from({ length: count }, (_, item) => ({ item, serial: serial.includes(item) }))

describe('runRecordings', () => {
  test('runs the serial ones first and alone, then the rest, and reports in order', async () => {
    const log: string[] = []
    let running = 0
    const aloneWhile: number[] = []
    const reported: number[] = []
    const phases: string[] = []
    await runRecordings(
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
      (phase) => phases.push(phase),
    )
    expect(log.slice(0, 2)).toEqual(['start 1', 'start 3'])
    expect(aloneWhile).toEqual([1, 1])
    expect(reported).toEqual([0, 1, 2, 3, 4, 5])
    expect(phases).toEqual(['serial', 'pooled'])
  })

  test('concurrency 1 runs in order, serial or not', async () => {
    const log: number[] = []
    await runRecordings(
      jobs([2], 4),
      1,
      async (item) => void log.push(item),
      () => undefined,
    )
    expect(log).toEqual([0, 1, 2, 3])
  })

  test('runs at most the limit at once', async () => {
    const gates = [0, 1, 2, 3].map(() => Promise.withResolvers<void>())
    const started: number[] = []
    let running = 0
    let peak = 0
    const done = runRecordings(
      jobs([], 4),
      2,
      async (item) => {
        started.push(item)
        peak = Math.max(peak, ++running)
        await gates[item]?.promise
        running--
      },
      () => undefined,
    )
    await turn()
    expect(started).toEqual([0, 1])
    gates[1]?.resolve()
    await turn()
    expect(started).toEqual([0, 1, 2])
    for (const gate of gates) gate.resolve()
    await done
    expect(peak).toBe(2)
  })

  test('after a failure it starts nothing new, waits for what runs, reports what finished and throws', async () => {
    const slow = Promise.withResolvers<void>()
    const started: number[] = []
    const reported: number[] = []
    let slowEnded = false
    let settled = false
    const done = runRecordings(
      jobs([], 4),
      2,
      async (item) => {
        started.push(item)
        if (item === 0) {
          await slow.promise
          slowEnded = true
          return item
        }
        throw new Error('one failed')
      },
      (value) => reported.push(value),
    ).then(
      () => 'resolved',
      (error: unknown) => {
        settled = true
        return error
      },
    )
    await turn()
    await turn()
    expect(settled).toBe(false)
    slow.resolve()
    expect(await done).toEqual(new Error('one failed'))
    expect(slowEnded).toBe(true)
    expect(started).toEqual([0, 1])
    expect(reported).toEqual([0])
  })

  test('a failure in the serial phase keeps the pooled phase from starting', async () => {
    const started: number[] = []
    const failure = await runRecordings(
      jobs([1], 4),
      3,
      async (item) => {
        started.push(item)
        if (item === 1) throw new Error('serial failed')
      },
      () => undefined,
    ).catch((error: unknown) => error)
    expect(failure).toEqual(new Error('serial failed'))
    expect(started).toEqual([1])
  })
})
