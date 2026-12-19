// One transform setup's threads (D314): one to start, one more each time transforms queue behind
// threads that are all busy, up to a third of the run's workers, and never one closed. This file is
// the dispatch alone, over threads it is handed, so it is tested with fake ones; `services.ts` makes
// the real threads and their channels.
import { unavailable } from '@provino/rpc'
import type { TransformServiceReply, TransformServiceRequest } from '@provino/types'

/**
 * What the pool sends one thread, in order on one channel: a request tagged with the id its reply
 * carries, files to forget, or rules another thread of the setup demoted.
 * @internal
 */
export type PoolMessage =
  | { readonly kind: 'request'; readonly id: number; readonly request: TransformServiceRequest }
  | { readonly kind: 'forget'; readonly paths: readonly string[] }
  | { readonly kind: 'demote'; readonly rules: readonly number[] }

/**
 * What a thread sends on the pool's channel: the reply to a request by its id, or rules its
 * transforms demoted.
 * @internal
 */
export type DispatchOut =
  | { readonly kind: 'reply'; readonly id: number; readonly reply: TransformServiceReply }
  | { readonly kind: 'demoted'; readonly rules: readonly number[] }

/**
 * One thread, as the pool sees it.
 * @internal
 */
export interface PoolThread {
  /** Sends `message`. A request is answered through `PoolThreadEvents.reply`, with its id. */
  send(message: PoolMessage): void
}

/**
 * What a thread tells its pool.
 * @internal
 */
export interface PoolThreadEvents {
  /** The thread has loaded what it needs to answer, and takes requests. */
  ready(): void
  /** The answer to the request sent with `id`: a thread may answer out of order. */
  reply(id: number, reply: TransformServiceReply): void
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
  /** The setup's first thread, which is ready already. */
  first(events: PoolThreadEvents): PoolThread
  /** Starts one more thread: it is busy until it calls `ready`. */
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
   * The answer to `request`, from an idle thread or, when none is, from a busy one with room: a
   * promise, or `null` for a `forget`, which every thread is sent. A `ready` is asked once and
   * its answer kept.
   */
  serve(
    request: TransformServiceRequest,
  ): TransformServiceReply | Promise<TransformServiceReply> | null
  /** Every thread drops what it remembers about `paths`. */
  forget(paths: readonly string[]): void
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

/**
 * How many requests a thread holds at once: the one it serves and the next, queued in its port, so
 * it never waits for this thread to hand it work between two.
 */
const DEPTH = 2

interface Answer {
  readonly kind: TransformServiceRequest['kind']
  readonly answer: (reply: TransformServiceReply) => void
}

interface Slot {
  readonly thread: PoolThread
  ready: boolean
  /** Its requests by id, in the order they were sent: the first is the one it serves. */
  readonly inFlight: Map<number, Answer>
}

interface Waiting extends Answer {
  readonly request: TransformServiceRequest
}

/**
 * The dispatch of one setup's requests: each goes to an idle thread, lowest first, else to the
 * lowest busy one that holds fewer than two, else waits in arrival order. When every thread is busy
 * (a starting one counts) and two or more transforms wait (queued, or sent second to a thread that
 * has not started them), one more thread starts, until `cap`; `key` and `ready` requests never
 * grow the pool. A rule one thread demotes is sent to the others, and to every thread started
 * after, before any request.
 * @internal
 */
export function createServicePool(options: ServicePoolOptions): ServicePool {
  const slots: Slot[] = []
  const queue: Waiting[] = []
  const demoted = new Set<number>()
  let nextId = 0
  let stopped: string | undefined
  let readyReply: TransformServiceReply | undefined
  let readyAsk: Promise<TransformServiceReply> | undefined

  /** An idle thread, else a busy one with room, lowest first. */
  function target(): Slot | undefined {
    let roomy: Slot | undefined
    for (const slot of slots) {
      if (!slot.ready) continue
      if (slot.inFlight.size === 0) return slot
      if (roomy === undefined && slot.inFlight.size < DEPTH) roomy = slot
    }
    return roomy
  }

  function send(slot: Slot, waiting: Waiting): void {
    const id = nextId++
    slot.inFlight.set(id, waiting)
    slot.thread.send({ kind: 'request', id, request: waiting.request })
  }

  function pump(): void {
    while (queue.length > 0 && stopped === undefined) {
      const slot = target()
      if (slot === undefined) return
      send(slot, queue.shift() as Waiting)
    }
  }

  /** The transforms no thread has started: those queued, and those sent behind another. */
  function waitingTransforms(): number {
    let count = 0
    for (const waiting of queue) if (waiting.kind === 'transform') count++
    for (const slot of slots) {
      let first = true
      for (const sent of slot.inFlight.values()) {
        if (!first && sent.kind === 'transform') count++
        first = false
      }
    }
    return count
  }

  function add(spawn: (events: PoolThreadEvents) => PoolThread, ready: boolean): void {
    const slot: Slot = {
      thread: spawn({
        ready() {
          if (slot.ready) return
          slot.ready = true
          pump()
        },
        reply(id, reply) {
          const sent = slot.inFlight.get(id)
          if (sent === undefined) return
          slot.inFlight.delete(id)
          sent.answer(reply)
          pump()
        },
        demoted(rules) {
          const fresh = rules.filter((rule) => !demoted.has(rule))
          if (fresh.length === 0) return
          for (const rule of fresh) demoted.add(rule)
          for (const other of slots) {
            if (other !== slot) other.thread.send({ kind: 'demote', rules: fresh })
          }
        },
      }),
      ready,
      inFlight: new Map(),
    }
    slots.push(slot)
    if (demoted.size > 0) slot.thread.send({ kind: 'demote', rules: [...demoted] })
  }

  function enqueue(request: TransformServiceRequest): Promise<TransformServiceReply> {
    return new Promise((answer) => {
      const waiting: Waiting = { request, kind: request.kind, answer }
      const idle = queue.length === 0 ? target() : undefined
      if (idle !== undefined && idle.inFlight.size === 0) {
        send(idle, waiting)
      } else {
        queue.push(waiting)
        pump()
      }
      const busy = slots.every((slot) => !slot.ready || slot.inFlight.size > 0)
      if (busy && slots.length < pool.cap && waitingTransforms() >= 2) {
        add((events) => options.start(events), false)
      }
    })
  }

  const pool: ServicePool = {
    cap: options.cap,
    get size() {
      return slots.length
    },
    serve(request) {
      if (stopped !== undefined) return unavailable('the transform service has exited')
      if (request.kind === 'forget') {
        pool.forget(request.paths)
        return null
      }
      if (request.kind !== 'ready') return enqueue(request)
      // Every thread of the setup has the same answer: ask once, and keep it.
      if (readyReply !== undefined) return readyReply
      readyAsk ??= enqueue(request).then((reply) => {
        if (reply.kind === 'ready') readyReply = reply
        else readyAsk = undefined
        return reply
      })
      return readyAsk
    },
    forget(paths) {
      for (const slot of slots) slot.thread.send({ kind: 'forget', paths })
    },
    stop(reason) {
      if (stopped !== undefined) return
      stopped = reason
      const answers = [...slots.flatMap((slot) => [...slot.inFlight.values()]), ...queue]
      for (const slot of slots) slot.inFlight.clear()
      queue.length = 0
      for (const { answer } of answers) answer(unavailable(reason))
    },
  }
  add((events) => options.first(events), true)
  return pool
}
