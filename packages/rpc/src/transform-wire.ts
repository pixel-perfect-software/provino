// The wire of the transform service: the coordinator's end and a worker's end of a channel are two
// nodes that may not import each other, so both take what they share from here. A worker's `require`
// is synchronous, so a request is answered before it returns: a thread (or the inline worker) waits on
// a shared integer with `Atomics.wait`, a fork reads its extra pipe with `readSync`. Either way "the
// service is gone" is an answer (`unavailable`), never a hang.
import { readSync, writeSync } from 'node:fs'
import { type MessagePort, receiveMessageOnPort } from 'node:worker_threads'
import type {
  TransformServiceClient,
  TransformServiceReply,
  TransformServiceRequest,
} from '@provino/types'

/** The size of a frame's length prefix. */
const HEADER_BYTES = 4

/** The largest body a frame may announce: a source file and its reply stay far below it. */
export const MAX_FRAME_BYTES: number = 256 * 1024 * 1024

/**
 * A frame that could not be read: a length above the limit, or a body that is not JSON.
 * @internal
 */
export class FrameError extends Error {
  override readonly name: string = 'FrameError'
}

/**
 * Encodes one message as a frame: a 4-byte big-endian byte length, then that many bytes of UTF-8 JSON.
 * @internal
 */
export function encodeFrame(value: unknown): Buffer {
  const text = JSON.stringify(value)
  const length = Buffer.byteLength(text)
  const frame = Buffer.allocUnsafe(HEADER_BYTES + length)
  frame.writeUInt32BE(length, 0)
  frame.write(text, HEADER_BYTES)
  return frame
}

/**
 * Reads frames from a byte stream that cuts them anywhere.
 * @internal
 */
export interface FrameDecoder {
  /** Adds bytes and returns every message they complete, in order. Throws a `FrameError`. */
  push(chunk: Uint8Array): unknown[]
  /** The bytes held for a frame that is not whole yet. */
  readonly pending: number
}

/**
 * Makes a decoder for one direction of one channel.
 * @internal
 */
export function createFrameDecoder(): FrameDecoder {
  let parts: Buffer[] = []
  let size = 0
  // The size of the frame at the front, once its header has been read.
  let need = 0
  const flat = (): Buffer => {
    if (parts.length > 1) parts = [Buffer.concat(parts, size)]
    return parts[0] ?? Buffer.alloc(0)
  }
  return {
    get pending() {
      return size
    },
    push(chunk) {
      // A copy: a reader may reuse the bytes it hands over.
      parts.push(Buffer.from(chunk))
      size += chunk.length
      const messages: unknown[] = []
      for (;;) {
        if (need === 0) {
          if (size < HEADER_BYTES) break
          const length = flat().readUInt32BE(0)
          if (length > MAX_FRAME_BYTES) {
            throw new FrameError(
              `a frame announces ${length} bytes, over the limit of ${MAX_FRAME_BYTES}`,
            )
          }
          need = HEADER_BYTES + length
        }
        if (size < need) break
        const held = flat()
        const text = held.toString('utf8', HEADER_BYTES, need)
        try {
          messages.push(JSON.parse(text))
        } catch (cause) {
          throw new FrameError('a frame does not hold JSON', { cause })
        }
        parts = need === size ? [] : [held.subarray(need)]
        size -= need
        need = 0
      }
      return messages
    },
  }
}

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

/**
 * The reply that says a service cannot answer.
 * @internal
 */
export const unavailable = (reason: string): TransformServiceReply => ({
  kind: 'unavailable',
  reason,
})

/**
 * Whether a value read off a channel is a reply at all.
 * @internal
 */
export function isReply(value: unknown): value is TransformServiceReply {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { kind?: unknown }).kind === 'string'
  )
}

/**
 * A client whose requests return the reply itself: the caller waits.
 * @internal
 */
export interface BlockingTransformClient extends TransformServiceClient {
  request(request: TransformServiceRequest): TransformServiceReply
}

/**
 * Options of {@link createPortClient}.
 * @internal
 */
export interface PortClientOptions {
  /** The waiter's end of the channel; the reply is read from it with `receiveMessageOnPort`. */
  readonly port: MessagePort
  /** The integers both ends share, from {@link newSignal}. */
  readonly signal: Int32Array
  /** The length of one wait, for a test; default 1 s. */
  readonly sliceMs?: number
  /** How long the heartbeat may stand still before the service is treated as gone; default 60 s. */
  readonly deadlineMs?: number
}

/**
 * A blocking client over a `MessagePort` and a shared integer, for a worker thread, the inline
 * worker or the coordinator's own loaders.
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
        ? unavailable(`no transform service is running for ${request.service}`)
        : client.request(request)
    },
  }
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

const sleeper = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))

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
  const decoder = createFrameDecoder()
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
      // One request is in flight, so a chunk completes at most one reply.
      const [message] = decoder.push(chunk.subarray(0, count))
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
