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
  readonly events: PoolThreadEvents
  readonly sent: PoolMessage[]
  /** The ids of the requests it holds, oldest first. */
  readonly pending: number[]
  /** Answers the oldest request it holds, or the one sent as `name`. */
  answer(reply?: TransformServiceReply, name?: string): void
}

/** A pool over fake threads; the first is ready at once, the others when the test says so. */
function fakePool(cap: number): { pool: ServicePool; threads: FakeThread[] } {
  const threads: FakeThread[] = []
  const make = (events: PoolThreadEvents): { send(message: PoolMessage): void } => {
    const thread: FakeThread = {
      events,
      sent: [],
      pending: [],
      answer(reply = { kind: 'done' }, name) {
        const index =
          name === undefined
            ? 0
            : thread.pending.findIndex((id) =>
                thread.sent.some(
                  (message) =>
                    message.kind === 'request' &&
                    message.id === id &&
                    'filename' in message.request &&
                    message.request.filename === `/p/${name}.js`,
                ),
              )
        const [id] = thread.pending.splice(index, 1)
        if (id !== undefined) events.reply(id, reply)
      },
    }
    threads.push(thread)
    return {
      send(message) {
        thread.sent.push(message)
        if (message.kind === 'request') thread.pending.push(message.id)
      },
    }
  }
  const pool = createServicePool({ cap, first: make, start: make })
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

function key(name: string): TransformServiceRequest {
  return {
    kind: 'key',
    service: 's',
    filename: `/p/${name}.js`,
    source: name,
    instrument: false,
    mode: 'sync',
  }
}

const filenames = (thread: FakeThread | undefined): string[] =>
  (thread?.sent ?? []).flatMap((message) =>
    message.kind === 'request' && 'filename' in message.request ? [message.request.filename] : [],
  )

/** Lets the promise reactions of answered requests run. */
const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('the transform service pool', () => {
  it('the cap is a third of the workers, at least one, and a burst of transforms grows to it', () => {
    const table: [workers: number, cap: number][] = [
      [1, 1],
      [2, 1],
      [3, 1],
      [5, 1],
      [6, 2],
      [11, 3],
      [12, 4],
    ]
    for (const [workers, cap] of table) {
      expect(poolCapFor(workers)).toBe(cap)
      const { pool } = fakePool(poolCapFor(workers))
      for (let i = 0; i < 20; i++) pool.serve(transform(`f${i}`))
      expect(pool.size).toBe(cap)
    }
  })

  it('a burst of keys on one busy thread starts no thread: only transforms grow the pool', () => {
    const { pool } = fakePool(3)
    for (let i = 0; i < 20; i++) pool.serve(key(`k${i}`))
    expect(pool.size).toBe(1)
    // Two transforms waiting behind the keys are load.
    pool.serve(transform('a'))
    expect(pool.size).toBe(1)
    pool.serve(transform('b'))
    expect(pool.size).toBe(2)
  })

  it('a cold burst is served whole on the cap of threads', async () => {
    const { pool, threads } = fakePool(3)
    const replies = Array.from({ length: 20 }, (_, i) => pool.serve(transform(`f${i}`)))
    for (const thread of threads.slice(1)) thread.events.ready()
    // Every thread holds the request it serves and the next.
    expect(threads.map((thread) => filenames(thread).length)).toEqual([2, 2, 2])
    for (let round = 0; round < 20; round++) {
      for (const thread of threads) thread.answer()
      await settled()
    }
    expect(await Promise.all(replies)).toEqual(Array(20).fill({ kind: 'done' }))
    expect(pool.size).toBe(3)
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

  it('grows when every thread is busy and two transforms wait, the second in flight included', () => {
    const { pool, threads } = fakePool(3)
    pool.serve(transform('a'))
    // The busy thread takes the next one too: one transform waits behind it.
    pool.serve(transform('b'))
    expect(filenames(threads[0])).toEqual(['/p/a.js', '/p/b.js'])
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
    expect(filenames(threads[0])).toEqual(['/p/f0.js', '/p/f1.js'])
  })

  it('a busy thread gets a second request only when no thread is idle', async () => {
    const { pool, threads } = fakePool(2)
    for (const name of ['a', 'b', 'c']) pool.serve(transform(name))
    threads[1]?.events.ready()
    expect(filenames(threads[1])).toEqual(['/p/c.js'])
    threads[0]?.answer()
    threads[0]?.answer()
    await settled()
    // Thread 0 is idle and thread 1 busy: the next goes to thread 0, not behind thread 1's.
    pool.serve(transform('d'))
    expect(filenames(threads[0])).toEqual(['/p/a.js', '/p/b.js', '/p/d.js'])
    expect(filenames(threads[1])).toEqual(['/p/c.js'])
    // Both busy, neither full: the lowest takes it.
    pool.serve(transform('e'))
    expect(filenames(threads[0])).toEqual(['/p/a.js', '/p/b.js', '/p/d.js', '/p/e.js'])
    expect(filenames(threads[1])).toEqual(['/p/c.js'])
  })

  it('replies are matched by id when a thread answers out of order', async () => {
    const { pool, threads } = fakePool(1)
    const first = pool.serve(transform('a'))
    const second = pool.serve(transform('b'))
    threads[0]?.answer({ kind: 'local' }, 'b')
    threads[0]?.answer({ kind: 'done' }, 'a')
    expect(await first).toEqual({ kind: 'done' })
    expect(await second).toEqual({ kind: 'local' })
  })

  it('requests are served in the order they came, by whichever thread has room', async () => {
    const { pool, threads } = fakePool(2)
    const order: string[] = []
    const names = ['a', 'b', 'c', 'd', 'e', 'f']
    const replies = names.map((name) =>
      Promise.resolve(pool.serve(transform(name))).then(() => order.push(name)),
    )
    // Thread 0 holds a and b; c started thread 1, which takes c and d once ready.
    threads[1]?.events.ready()
    expect(filenames(threads[0])).toEqual(['/p/a.js', '/p/b.js'])
    expect(filenames(threads[1])).toEqual(['/p/c.js', '/p/d.js'])
    threads[1]?.answer()
    expect(filenames(threads[1])).toEqual(['/p/c.js', '/p/d.js', '/p/e.js'])
    threads[0]?.answer()
    expect(filenames(threads[0])).toEqual(['/p/a.js', '/p/b.js', '/p/f.js'])
    for (let i = 0; i < 2; i++) for (const thread of threads) thread.answer()
    await Promise.all(replies)
    expect([...order].sort()).toEqual(names)
  })

  it('forget reaches every thread, starting ones included', () => {
    const { pool, threads } = fakePool(3)
    for (let i = 0; i < 5; i++) pool.serve(transform(`f${i}`))
    expect(pool.size).toBe(3)
    pool.forget(['/p/a.js'])
    for (const thread of threads)
      expect(thread.sent).toContainEqual({ kind: 'forget', paths: ['/p/a.js'] })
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
    expect(pool.size).toBe(3)
    // The new thread hears of it before any request.
    threads[2]?.events.ready()
    expect(threads[2]?.sent[0]).toEqual({ kind: 'demote', rules: [0] })
    expect(threads[2]?.sent.slice(1).every((message) => message.kind === 'request')).toBe(true)
  })

  it('ready is asked once and the answer kept for every later worker', async () => {
    const { pool, threads } = fakePool(3)
    const ask = { kind: 'ready', service: 's' } as const
    const replies = Array.from({ length: 8 }, () => pool.serve(ask))
    // A burst of workers starting is not load: one ask, no new thread.
    expect(pool.size).toBe(1)
    expect(filenames(threads[0])).toEqual([])
    expect(threads[0]?.sent.length).toBe(1)
    const ready: TransformServiceReply = { kind: 'ready', loads: [{ ok: true }], envDelta: {} }
    threads[0]?.answer(ready)
    expect(await Promise.all(replies)).toEqual(Array(8).fill(ready))
    expect(pool.serve(ask)).toEqual(ready)
    expect(threads[0]?.sent.length).toBe(1)
  })

  it('a ready answered with anything else is asked again', async () => {
    const { pool, threads } = fakePool(1)
    const ask = { kind: 'ready', service: 's' } as const
    const first = pool.serve(ask)
    threads[0]?.answer({ kind: 'unavailable', reason: 'not yet' })
    expect(await first).toEqual({ kind: 'unavailable', reason: 'not yet' })
    const again = pool.serve(ask)
    expect(threads[0]?.sent.length).toBe(2)
    threads[0]?.answer({ kind: 'ready', loads: [], envDelta: {} })
    expect(await again).toEqual({ kind: 'ready', loads: [], envDelta: {} })
  })

  it('threads are never closed: a stop answers every waiter unavailable and starts nothing', async () => {
    const { pool } = fakePool(2)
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
    expect(pool.size).toBe(2)
  })
})
