// The coordinator's half of a transform channel: the shared integer both ends of a port wait and wake
// on, and a blocking client over it for the coordinator's own loaders (a global setup, the affected
// selection, an obsolete-snapshot cleanup), which run on the main thread beside no worker that waits.
// A worker's own client is `worker/transform-client.ts`, a copy: the two nodes may not import each
// other, and `test/transform-service.test.ts` runs one against the other.
import { type MessagePort, receiveMessageOnPort } from 'node:worker_threads'
import type {
  TransformServiceClient,
  TransformServiceReply,
  TransformServiceRequest,
} from '@provino/types'

/** The signal's states: nothing waiting, a reply is queued on the port, the service is gone. */
export const IDLE = 0
export const REPLIED = 1
export const GONE = 2

/** The signal's slots: the state, and a counter the service's thread bumps while it lives. */
const STATE = 0
const BEAT = 1

/** How long a wait lasts before it looks at the signal again. */
const SLICE_MS = 1000

/**
 * How long a waiter lets the heartbeat stand still before it treats the service as gone: longer
 * than the slowest file one transformer call is expected to take, since the thread beats between
 * calls and cannot beat inside one.
 */
export const DEADLINE_MS = 60_000

/**
 * Makes the shared integers of a port channel: the state and the service's heartbeat.
 * @internal
 */
export function newSignal(): Int32Array {
  return new Int32Array(new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT))
}

/**
 * The service's end: it is alive. A thread that dies with no exit handler run (it ran out of
 * memory, or was killed) stops beating, which is the only thing a waiter that blocks its own event
 * loop (an inline worker, the coordinator's own loaders) can still see.
 * @internal
 */
export function signalBeat(signal: Int32Array): void {
  Atomics.add(signal, BEAT, 1)
}

/**
 * The service's end: the reply is on the port, wake the waiter.
 * @internal
 */
export function signalReply(signal: Int32Array): void {
  signalBeat(signal)
  Atomics.store(signal, STATE, REPLIED)
  Atomics.notify(signal, STATE)
}

/**
 * The service has exited: wake the waiter, and make every later request `unavailable` at once.
 * @internal
 */
export function signalGone(signal: Int32Array): void {
  Atomics.store(signal, STATE, GONE)
  Atomics.notify(signal, STATE)
}

const unavailable = (reason: string): TransformServiceReply => ({ kind: 'unavailable', reason })

function isReply(value: unknown): value is TransformServiceReply {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { kind?: unknown }).kind === 'string'
  )
}

/**
 * A client whose requests return the reply itself.
 * @internal
 */
export interface BlockingClient extends TransformServiceClient {
  request(request: TransformServiceRequest): TransformServiceReply
}

/**
 * A blocking client over one port and its signal.
 * @internal
 */
export function createBlockingPortClient(
  port: MessagePort,
  signal: Int32Array,
  sliceMs: number = SLICE_MS,
  deadlineMs: number = DEADLINE_MS,
): BlockingClient {
  return {
    request(request: TransformServiceRequest) {
      if (Atomics.load(signal, STATE) === GONE) {
        return unavailable('the transform service has exited')
      }
      Atomics.compareExchange(signal, STATE, REPLIED, IDLE)
      while (receiveMessageOnPort(port) !== undefined) {}
      port.postMessage(request)
      if (request.kind === 'forget') return { kind: 'done' }
      let beat = Atomics.load(signal, BEAT)
      let beatAt = performance.now()
      for (;;) {
        const state = Atomics.load(signal, STATE)
        if (state === GONE) return unavailable('the transform service has exited')
        if (state === REPLIED) {
          const received = receiveMessageOnPort(port)
          Atomics.compareExchange(signal, STATE, REPLIED, IDLE)
          return isReply(received?.message)
            ? received.message
            : unavailable('the transform service sent no usable reply')
        }
        Atomics.wait(signal, STATE, IDLE, sliceMs)
        const now = Atomics.load(signal, BEAT)
        if (now !== beat) {
          beat = now
          beatAt = performance.now()
        } else if (performance.now() - beatAt > deadlineMs) {
          // The thread is not beating and has not answered: gone, whether or not it said so.
          signalGone(signal)
          return unavailable('the transform service stopped answering')
        }
      }
    },
  }
}

/**
 * One client for every service of a worker: a request goes to the channel of its `service`, and a
 * service with no channel is unavailable.
 * @internal
 */
export function routeByService(
  clients: ReadonlyMap<string, TransformServiceClient>,
): TransformServiceClient {
  return {
    request(request) {
      const client = clients.get(request.service)
      return client === undefined
        ? unavailable('no transform service is running for this setup')
        : client.request(request)
    },
  }
}
