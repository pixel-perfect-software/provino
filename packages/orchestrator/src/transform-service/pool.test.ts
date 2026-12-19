// The dispatch of one setup's requests over its threads (D314), with fake threads the test answers
// and makes ready itself: no real thread and no clock.
import type { TransformServiceReply, TransformServiceRequest } from '@provino/types'
import { describe, expect, it } from 'provino'
import {
  createServicePool,
  type PoolMessage,
  type PoolThreadEvents,
  poolCapFor,
  type ServicePool,
} from './pool.ts'

interface FakeThread {
  readonly index: number
  readonly events: PoolThreadEvents
  readonly sent: PoolMessage[]
  /** Answers the request it was sent last. */
  answer(reply?: TransformServiceReply): void
}

/** A pool over fake threads; the first is ready at once, the others when the test says so. */
function fakePool(cap: number): { pool: ServicePool; threads: FakeThread[] } {
  const threads: FakeThread[] = []
  const pool = createServicePool({
    cap,
    start(events) {
      const thread: FakeThread = {
        index: threads.length,
        events,
        sent: [],
        answer: (reply = { kind: 'done' }) => events.reply(reply),
      }
      threads.push(thread)
      if (thread.index === 0) events.ready()
      return { send: (message) => thread.sent.push(message) }
    },
  })
  return { pool, threads }
}

function transform(name: string): TransformServiceRequest {
  return {
    kind: 'transform',
    service: 's',
    filename: `/p/${name}.js`,
    source: name,
    instrument: false,
    key: null,
    mode: 'sync',
  }
}

const filenames = (thread: FakeThread | undefined): string[] =>
  (thread?.sent ?? []).flatMap((message) => ('filename' in message ? [message.filename] : []))

/** Lets the promise reactions of answered requests run. */
const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('the transform service pool', () => {
  it('the cap is a third of the workers, at least one', () => {
    expect([1, 2, 3, 5, 6, 11, 12].map(poolCapFor)).toEqual([1, 1, 1, 1, 2, 3, 4])
  })

  it('a cold burst grows to the cap and never past it', async () => {
    const { pool, threads } = fakePool(3)
    const replies = Array.from({ length: 20 }, (_, i) => pool.serve(transform(`f${i}`)))
    expect(pool.size).toBe(3)
    for (const thread of threads.slice(1)) thread.events.ready()
    // Every thread is busy with one request; the rest wait.
    expect(threads.map((thread) => filenames(thread).length)).toEqual([1, 1, 1])
    for (let round = 0; round < 20; round++) {
      for (const thread of threads) if (filenames(thread).length > round) thread.answer()
      await settled()
    }
    expect(await Promise.all(replies)).toEqual(Array(20).fill({ kind: 'done' }))
    expect(pool.size).toBe(3)
    expect(threads.length).toBe(3)
  })

  it('a warm trickle, one request at a time, keeps one thread', async () => {
    const { pool, threads } = fakePool(3)
    for (let i = 0; i < 10; i++) {
      const reply = pool.serve(transform(`f${i}`))
      threads[0]?.answer()
      expect(await reply).toEqual({ kind: 'done' })
    }
    expect(pool.size).toBe(1)
    expect(filenames(threads[0]).length).toBe(10)
  })

  it('one waiting request is not load: it starts no thread', () => {
    const { pool } = fakePool(3)
    pool.serve(transform('a'))
    pool.serve(transform('b'))
    expect(pool.size).toBe(1)
    pool.serve(transform('c'))
    expect(pool.size).toBe(2)
  })

  it('a starting thread counts as busy: a burst of 10 starts at most cap - 1 more', () => {
    const { pool, threads } = fakePool(4)
    for (let i = 0; i < 10; i++) pool.serve(transform(`f${i}`))
    expect(pool.size).toBe(4)
    // None of the new threads is ready, so none was sent a request yet.
    expect(threads.slice(1).map((thread) => thread.sent.length)).toEqual([0, 0, 0])
    expect(filenames(threads[0])).toEqual(['/p/f0.js'])
  })

  it('requests are served in the order they came, by whichever thread is free', async () => {
    const { pool, threads } = fakePool(2)
    const order: string[] = []
    const names = ['a', 'b', 'c', 'd', 'e', 'f']
    const replies = names.map((name) =>
      Promise.resolve(pool.serve(transform(name))).then(() => order.push(name)),
    )
    threads[1]?.events.ready()
    // Thread 0 took a, thread 1 took b when it was ready; the queue is c, d, e, f.
    expect(filenames(threads[0])).toEqual(['/p/a.js'])
    expect(filenames(threads[1])).toEqual(['/p/b.js'])
    threads[1]?.answer()
    expect(filenames(threads[1])).toEqual(['/p/b.js', '/p/c.js'])
    threads[0]?.answer()
    expect(filenames(threads[0])).toEqual(['/p/a.js', '/p/d.js'])
    threads[0]?.answer()
    threads[1]?.answer()
    threads[1]?.answer()
    threads[0]?.answer()
    await Promise.all(replies)
    expect([...filenames(threads[0]), ...filenames(threads[1])].sort()).toEqual(
      names.map((name) => `/p/${name}.js`),
    )
    expect(filenames(threads[0])).toEqual(['/p/a.js', '/p/d.js', '/p/e.js'])
    expect(filenames(threads[1])).toEqual(['/p/b.js', '/p/c.js', '/p/f.js'])
  })

  it('forget reaches every thread, starting ones included, and has no reply', () => {
    const { pool, threads } = fakePool(3)
    for (let i = 0; i < 4; i++) pool.serve(transform(`f${i}`))
    expect(pool.size).toBe(3)
    const forget: TransformServiceRequest = { kind: 'forget', service: 's', paths: ['/p/a.js'] }
    expect(pool.serve(forget)).toBeNull()
    for (const thread of threads) expect(thread.sent).toContainEqual(forget)
  })

  it('a rule one thread demotes is sent to the others, and to a thread started after', () => {
    const { pool, threads } = fakePool(3)
    for (let i = 0; i < 3; i++) pool.serve(transform(`f${i}`))
    expect(pool.size).toBe(2)
    threads[0]?.events.demoted([0])
    expect(threads[1]?.sent).toEqual([{ kind: 'demote', rules: [0] }])
    expect(threads[0]?.sent).not.toContainEqual({ kind: 'demote', rules: [0] })
    // Told once: a second report of the same rule sends nothing.
    threads[1]?.events.demoted([0])
    expect(threads[0]?.sent.filter((message) => message.kind === 'demote')).toEqual([])
    pool.serve(transform('f3'))
    pool.serve(transform('f4'))
    expect(pool.size).toBe(3)
    // The new thread hears of it before any request.
    threads[2]?.events.ready()
    expect(threads[2]?.sent[0]).toEqual({ kind: 'demote', rules: [0] })
    expect(threads[2]?.sent.slice(1).every((message) => message.kind === 'transform')).toBe(true)
  })

  it('ready is asked once and the answer kept for every later worker', async () => {
    const { pool, threads } = fakePool(3)
    const ask = { kind: 'ready', service: 's' } as const
    const replies = Array.from({ length: 8 }, () => pool.serve(ask))
    // A burst of workers starting is not load: one ask, no new thread.
    expect(pool.size).toBe(1)
    expect(threads[0]?.sent).toEqual([ask])
    const ready: TransformServiceReply = { kind: 'ready', loads: [{ ok: true }], envDelta: {} }
    threads[0]?.answer(ready)
    expect(await Promise.all(replies)).toEqual(Array(8).fill(ready))
    expect(pool.serve(ask)).toEqual(ready)
    expect(threads[0]?.sent).toEqual([ask])
  })

  it('threads are never closed: a stop answers every waiter unavailable and starts nothing', async () => {
    const { pool, threads } = fakePool(2)
    const replies = Array.from({ length: 4 }, (_, i) => pool.serve(transform(`f${i}`)))
    expect(pool.size).toBe(2)
    pool.stop('exit code 3')
    expect(await Promise.all(replies)).toEqual(
      Array(4).fill({ kind: 'unavailable', reason: 'exit code 3' }),
    )
    expect(pool.serve(transform('late'))).toEqual({
      kind: 'unavailable',
      reason: 'the transform service has exited',
    })
    // The pool has no way to close a thread: it only ever sends requests and demotions.
    const kinds = new Set(threads.flatMap((thread) => thread.sent.map((message) => message.kind)))
    expect([...kinds]).toEqual(['transform'])
    expect(pool.size).toBe(2)
  })

  it('two setups grow on their own', () => {
    const one = fakePool(3)
    const two = fakePool(3)
    for (let i = 0; i < 6; i++) one.pool.serve(transform(`f${i}`))
    two.pool.serve(transform('g'))
    expect(one.pool.size).toBe(3)
    expect(two.pool.size).toBe(1)
    two.pool.serve(transform('h'))
    two.pool.serve(transform('i'))
    expect(two.pool.size).toBe(2)
    expect(one.pool.size).toBe(3)
  })
})
