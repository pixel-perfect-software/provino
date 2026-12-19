// One transform setup's threads (D314): one to start, one more each time requests queue behind
// threads that are all busy, up to a third of the run's workers, and never one closed. This file is
// the dispatch alone, over threads it is handed, so it is tested with fake ones; `services.ts` makes
// the real threads and their channels.
import type { TransformServiceReply, TransformServiceRequest } from '@provino/types'

/**
 * What the pool sends one thread, in order on one channel: a request, or rules another thread of
 * the setup demoted.
 * @internal
 */
export type PoolMessage =
  | TransformServiceRequest
  | { readonly kind: 'demote'; readonly rules: readonly number[] }

/**
 * One thread, as the pool sees it.
 * @internal
 */
export interface PoolThread {
  /** Sends `message`. A request other than `forget` is answered through `PoolThreadEvents.reply`. */
  send(message: PoolMessage): void
}

/**
 * What a thread tells its pool.
 * @internal
 */
export interface PoolThreadEvents {
  /** The thread has loaded what it needs to answer, and takes requests. */
  ready(): void
  /** The answer to the request it was sent last. */
  reply(reply: TransformServiceReply): void
  /** Its transforms demoted these rules: the setup's other threads answer them `run-here` too. */
  demoted(rules: readonly number[]): void
}

/**
 * Options of {@link createServicePool}.
 * @internal
 */
export interface ServicePoolOptions {
  /** The most threads the pool starts. */
  readonly cap: number
  /** Starts one thread. The first is started at once; it is busy until it calls `ready`. */
  start(events: PoolThreadEvents): PoolThread
}

/**
 * A setup's threads.
 * @internal
 */
export interface ServicePool {
  /** The most threads it starts; a later run of the process may change it. */
  cap: number
  /** How many threads it has started. */
  readonly size: number
  /**
   * The answer to `request` from the first idle thread, once one is: a promise, or `null` for a
   * `forget`, which every thread is sent. A `ready` is asked once and its answer kept.
   */
  serve(
    request: TransformServiceRequest,
  ): TransformServiceReply | Promise<TransformServiceReply> | null
  /** A thread stopped: every waiter, and every later request, is answered `unavailable`. */
  stop(reason: string): void
}

/**
 * How many threads a setup may have for a run of `maxWorkers` workers: a third of them, at least
 * one.
 * @internal
 */
export function poolCapFor(maxWorkers: number): number {
  return Math.max(1, Math.floor(maxWorkers / 3))
}

interface Slot {
  thread: PoolThread | undefined
  /** `starting` and `busy` both mean it can't take a request now. */
  state: 'starting' | 'idle' | 'busy'
  answer: ((reply: TransformServiceReply) => void) | undefined
}

interface Waiting {
  readonly request: TransformServiceRequest
  readonly answer: (reply: TransformServiceReply) => void
}

const unavailable = (reason: string): TransformServiceReply => ({ kind: 'unavailable', reason })

/**
 * The dispatch of one setup's requests: each goes to an idle thread, lowest first, or waits in
 * arrival order. When a request finds every thread busy (a starting one counts) and at least two
 * requests waiting, one more thread starts, until `cap`. A rule one thread demotes is sent to the
 * others, and to every thread started after, before any request.
 * @internal
 */
export function createServicePool(options: ServicePoolOptions): ServicePool {
  const slots: Slot[] = []
  const queue: Waiting[] = []
  const demoted = new Set<number>()
  let cap = Math.max(1, options.cap)
  let stopped: string | undefined
  let readyReply: TransformServiceReply | undefined
  let readyWaiters: ((reply: TransformServiceReply) => void)[] | undefined

  function pump(): void {
    while (queue.length > 0 && stopped === undefined) {
      const slot = slots.find((one) => one.state === 'idle' && one.thread !== undefined)
      if (slot === undefined) return
      const next = queue.shift() as Waiting
      slot.state = 'busy'
      slot.answer = next.answer
      slot.thread?.send(next.request)
    }
  }

  function start(): void {
    const slot: Slot = { thread: undefined, state: 'starting', answer: undefined }
    slots.push(slot)
    slot.thread = options.start({
      ready() {
        if (slot.state !== 'starting') return
        slot.state = 'idle'
        pump()
      },
      reply(reply) {
        const answer = slot.answer
        slot.answer = undefined
        if (slot.state === 'busy') slot.state = 'idle'
        answer?.(reply)
        pump()
      },
      demoted(rules) {
        const fresh = rules.filter((rule) => !demoted.has(rule))
        if (fresh.length === 0) return
        for (const rule of fresh) demoted.add(rule)
        for (const other of slots) {
          if (other !== slot) other.thread?.send({ kind: 'demote', rules: fresh })
        }
      },
    })
    if (demoted.size > 0) slot.thread.send({ kind: 'demote', rules: [...demoted] })
    pump()
  }

  function enqueue(request: TransformServiceRequest): Promise<TransformServiceReply> {
    return new Promise((answer) => {
      queue.push({ request, answer })
      pump()
      if (queue.length >= 2 && slots.length < cap) start()
    })
  }

  start()
  return {
    get cap() {
      return cap
    },
    set cap(value: number) {
      cap = Math.max(1, value)
    },
    get size() {
      return slots.length
    },
    serve(request) {
      if (stopped !== undefined) return unavailable('the transform service has exited')
      if (request.kind === 'forget') {
        for (const slot of slots) slot.thread?.send(request)
        return null
      }
      if (request.kind !== 'ready') return enqueue(request)
      // Every thread of the setup has the same answer: ask once, and keep it.
      if (readyReply !== undefined) return readyReply
      if (readyWaiters !== undefined) {
        const waiters = readyWaiters
        return new Promise((answer) => waiters.push(answer))
      }
      const waiters: ((reply: TransformServiceReply) => void)[] = []
      readyWaiters = waiters
      return enqueue(request).then((reply) => {
        if (reply.kind === 'ready') readyReply = reply
        readyWaiters = undefined
        for (const waiter of waiters) waiter(reply)
        return reply
      })
    },
    stop(reason) {
      if (stopped !== undefined) return
      stopped = reason
      const answers = [
        ...slots.flatMap((slot) => (slot.answer === undefined ? [] : [slot.answer])),
        ...queue.map((waiting) => waiting.answer),
      ]
      for (const slot of slots) slot.answer = undefined
      queue.length = 0
      for (const answer of answers) answer(unavailable(reason))
    },
  }
}
