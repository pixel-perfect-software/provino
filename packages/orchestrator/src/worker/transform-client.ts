// The worker's blocking clients of the transform service. A worker's `require` is synchronous, so a
// request has to be answered before it returns: a thread (or the inline worker) waits on a shared
// integer with `Atomics.wait`, a fork reads its extra pipe with `readSync`. Either way "the service is
// gone" is an answer (`unavailable`), never a hang.
import { readSync, writeSync } from 'node:fs'
import { type MessagePort, receiveMessageOnPort } from 'node:worker_threads'
import type {
  TransformServiceClient,
  TransformServiceReply,
  TransformServiceRequest,
} from '@provino/types'

// The frame format is the coordinator's `transform-service/frame.ts` (a 4-byte big-endian length, then
// UTF-8 JSON). The worker entry may not import the coordinator's, so this is the worker's small copy;
// `pipe-router.test.ts` runs the two against each other over a real fork.
function encodeFrame(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value), 'utf8')
  const frame = Buffer.allocUnsafe(4 + body.length)
  frame.writeUInt32BE(body.length, 0)
  body.copy(frame, 4)
  return frame
}

/** Collects bytes until one whole frame is there; returns its message, or `undefined` for more. */
function createFrameReader(): { push(chunk: Uint8Array): unknown } {
  let held: Buffer = Buffer.alloc(0)
  return {
    push(chunk) {
      held = Buffer.concat([held, chunk])
      if (held.length < 4) return undefined
      const end = 4 + held.readUInt32BE(0)
      if (held.length < end) return undefined
      const message: unknown = JSON.parse(held.toString('utf8', 4, end))
      held = held.subarray(end)
      return message
    },
  }
}

/** The signal's states: nothing waiting, a reply is queued on the port, the service is gone. */
const IDLE = 0
const REPLIED = 1
const GONE = 2

/** The signal's slots: the state, and the heartbeat counter the service's thread bumps. */
const STATE = 0
const BEAT = 1

/** How long a wait lasts before it looks at the signal again. */
const SLICE_MS = 1000

/** How long the heartbeat may stand still, with no reply, before the service is treated as gone. */
const DEADLINE_MS = 60_000

const unavailable = (reason: string): TransformServiceReply => ({ kind: 'unavailable', reason })

/**
 * Makes the shared integers of a port channel: the state and the service's heartbeat, shared by
 * both ends.
 * @internal
 */
export function createChannelSignal(): Int32Array {
  return new Int32Array(new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT))
}

/**
 * The service's end: the reply is on the port, wake the worker.
 * @internal
 */
export function signalReply(signal: Int32Array): void {
  Atomics.add(signal, BEAT, 1)
  Atomics.store(signal, STATE, REPLIED)
  Atomics.notify(signal, STATE)
}

/**
 * The coordinator's end: the service has exited. Wakes a waiting worker, and every later request
 * is `unavailable` at once.
 * @internal
 */
export function signalGone(signal: Int32Array): void {
  Atomics.store(signal, STATE, GONE)
  Atomics.notify(signal, STATE)
}

/**
 * Options of {@link createPortClient}.
 * @internal
 */
export interface PortClientOptions {
  /** The worker's end of the channel; the reply is read from it with `receiveMessageOnPort`. */
  readonly port: MessagePort
  /** The integer both ends share, from {@link createChannelSignal}. */
  readonly signal: Int32Array
  /** The length of one wait, for a test; default 1 s. */
  readonly sliceMs?: number
  /** How long the heartbeat may stand still before the service is treated as gone; default 60 s. */
  readonly deadlineMs?: number
}

/**
 * A client whose requests return the reply itself: the worker waits.
 * @internal
 */
export interface BlockingTransformClient extends TransformServiceClient {
  request(request: TransformServiceRequest): TransformServiceReply
}

/**
 * A client over a `MessagePort` and a shared integer, for a worker thread or the inline worker.
 * @internal
 */
export function createPortClient(options: PortClientOptions): BlockingTransformClient {
  const { port, signal } = options
  const sliceMs = options.sliceMs ?? SLICE_MS
  const deadlineMs = options.deadlineMs ?? DEADLINE_MS
  return {
    request(request) {
      if (Atomics.load(signal, STATE) === GONE) {
        return unavailable('the transform service has exited')
      }
      // A reply left from an earlier request that was given up is dropped.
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
          // A thread that is not beating and has not answered is gone, whether or not it said so.
          signalGone(signal)
          return unavailable('the transform service stopped answering')
        }
      }
    },
  }
}

function isReply(value: unknown): value is TransformServiceReply {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { kind?: unknown }).kind === 'string'
  )
}

/**
 * The calls a pipe client makes, so a test can stand in for one: Node's own by default.
 * @internal
 */
export interface PipeIo {
  /** Reads into `into`; returns the byte count, 0 at end of file, and throws `EAGAIN` when empty. */
  read(fd: number, into: Buffer): number
  /** Writes `length` bytes of `from` at `offset`; returns how many went, and throws `EAGAIN` when full. */
  write(fd: number, from: Buffer, offset: number, length: number): number
  /** Waits for `ms` without the event loop. */
  sleep(ms: number): void
}

/**
 * Node's own calls: `readSync`, `writeSync` and an `Atomics.wait` on a private buffer.
 * @internal
 */
export const nodePipeIo: PipeIo = {
  read: (fd, into) => readSync(fd, into, 0, into.length, null),
  write: (fd, from, offset, length) => writeSync(fd, from, offset, length),
  sleep(ms) {
    Atomics.wait(sleeper, 0, 0, ms)
  },
}
const sleeper = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))

/** How long a non-blocking descriptor is left alone before it is tried again. */
const EAGAIN_BACKOFF_MS = 1
const READ_CHUNK_BYTES = 64 * 1024

const isAgain = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException | null)?.code === 'EAGAIN'

/**
 * Options of {@link createPipeClient}.
 * @internal
 */
export interface PipeClientOptions {
  /** The descriptor of the extra stdio pipe. */
  readonly fd: number
  readonly io?: PipeIo
}

/**
 * A client over a fork's extra stdio pipe: length-prefixed frames, written and read with blocking
 * calls. It is correct whether or not the descriptor is in blocking mode: an `EAGAIN` waits 1 ms and
 * tries again. End of file, or any other error, means the coordinator is gone and ends the
 * channel for good.
 * @internal
 */
export function createPipeClient(options: PipeClientOptions): BlockingTransformClient {
  const { fd } = options
  const io = options.io ?? nodePipeIo
  const reader = createFrameReader()
  const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES)
  // A service that says it is unavailable ends that service for this worker; only a failure of the
  // pipe itself (end of file, a read or write error, a frame that can't be read) ends every one.
  const goneServices = new Map<string, string>()
  let channelGone: string | null = null

  function writeAll(frame: Buffer): void {
    let offset = 0
    while (offset < frame.length) {
      try {
        offset += io.write(fd, frame, offset, frame.length - offset)
      } catch (error) {
        if (!isAgain(error)) throw error
        io.sleep(EAGAIN_BACKOFF_MS)
      }
    }
  }

  function readReply(): TransformServiceReply {
    for (;;) {
      let count: number
      try {
        count = io.read(fd, chunk)
      } catch (error) {
        if (isAgain(error)) {
          io.sleep(EAGAIN_BACKOFF_MS)
          continue
        }
        // Some platforms report the closed end as an error instead of 0 bytes.
        if ((error as NodeJS.ErrnoException | null)?.code === 'EOF') return endOfChannel()
        throw error
      }
      if (count === 0) return endOfChannel()
      const message = reader.push(chunk.subarray(0, count))
      if (message !== undefined) {
        if (isReply(message)) return message
        channelGone = 'the transform service sent no usable reply'
        return unavailable(channelGone)
      }
    }
  }

  function endOfChannel(): TransformServiceReply {
    channelGone = 'the transform service closed the channel'
    return unavailable(channelGone)
  }

  return {
    request(request: TransformServiceRequest) {
      if (channelGone !== null) return unavailable(channelGone)
      const ended = goneServices.get(request.service)
      if (ended !== undefined) return unavailable(ended)
      try {
        writeAll(encodeFrame(request))
        if (request.kind === 'forget') return { kind: 'done' }
        const reply = readReply()
        if (reply.kind === 'unavailable' && channelGone === null) {
          goneServices.set(request.service, reply.reason)
        }
        return reply
      } catch (error) {
        channelGone = `the transform service channel failed (${error instanceof Error ? error.message : String(error)})`
        return unavailable(channelGone)
      }
    },
  }
}

/**
 * What a worker is handed to reach the transform services (transport-level, never in a
 * `WorkerInit`): a port and signal per service (a thread or the inline worker), or one pipe
 * descriptor (a fork).
 * @internal
 */
export interface TransformChannels {
  readonly client: TransformServiceClient
  /** Where the services put what they make when the project has no transform cache. */
  readonly hostedDir?: string
}

const unavailableFor = (service: string): TransformServiceReply =>
  unavailable(`no transform service is running for ${service}`)

/**
 * The client for what the transport handed `main`: `undefined` when it handed none (no service runs,
 * a native project, Windows forks). A thread's or inline worker's `channels` is `{ services, hostedDir? }`; a
 * fork's is `{ fd, hostedDir? }`.
 * @internal
 */
export function transformChannelsFrom(channels: unknown): TransformChannels | undefined {
  if (typeof channels !== 'object' || channels === null) return undefined
  const given = channels as {
    services?: unknown
    fd?: unknown
    hostedDir?: unknown
  }
  const hosted = typeof given.hostedDir === 'string' ? { hostedDir: given.hostedDir } : {}
  if (typeof given.fd === 'number') {
    return { client: createPipeClient({ fd: given.fd }), ...hosted }
  }
  if (!Array.isArray(given.services)) return undefined
  const clients = new Map<string, BlockingTransformClient>()
  for (const entry of given.services as readonly {
    service: string
    port: MessagePort
    signal: Int32Array
  }[]) {
    clients.set(entry.service, createPortClient({ port: entry.port, signal: entry.signal }))
  }
  return {
    client: {
      request(request) {
        const client = clients.get(request.service)
        return client === undefined ? unavailableFor(request.service) : client.request(request)
      },
    },
    ...hosted,
  }
}
