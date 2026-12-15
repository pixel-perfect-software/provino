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

/** How long a wait lasts before it looks at the signal again. */
const SLICE_MS = 1000

/**
 * Makes the shared integer of a port channel.
 * @internal
 */
export function newSignal(): Int32Array {
  return new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
}

/**
 * The service's end: the reply is on the port, wake the waiter.
 * @internal
 */
export function signalReply(signal: Int32Array): void {
  Atomics.store(signal, 0, REPLIED)
  Atomics.notify(signal, 0)
}

/**
 * The service has exited: wake the waiter, and make every later request `unavailable` at once.
 * @internal
 */
export function signalGone(signal: Int32Array): void {
  Atomics.store(signal, 0, GONE)
  Atomics.notify(signal, 0)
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
): BlockingClient {
  return {
    request(request: TransformServiceRequest) {
      if (Atomics.load(signal, 0) === GONE) return unavailable('the transform service has exited')
      Atomics.compareExchange(signal, 0, REPLIED, IDLE)
      while (receiveMessageOnPort(port) !== undefined) {}
      port.postMessage(request)
      if (request.kind === 'forget') return { kind: 'done' }
      for (;;) {
        const state = Atomics.load(signal, 0)
        if (state === GONE) return unavailable('the transform service has exited')
        if (state === REPLIED) {
          const received = receiveMessageOnPort(port)
          Atomics.compareExchange(signal, 0, REPLIED, IDLE)
          return isReply(received?.message)
            ? received.message
            : unavailable('the transform service sent no usable reply')
        }
        Atomics.wait(signal, 0, IDLE, sliceMs)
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
