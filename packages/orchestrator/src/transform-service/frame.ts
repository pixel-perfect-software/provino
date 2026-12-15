// Length-prefixed JSON frames, the wire format of the transform service's pipe channel: a 4-byte
// big-endian byte length, then that many bytes of UTF-8 JSON. A fork's blocking client and the
// coordinator's router both speak it; a port channel needs no frames.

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
 * Encodes one message as a frame.
 * @internal
 */
export function encodeFrame(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value), 'utf8')
  const frame = Buffer.allocUnsafe(HEADER_BYTES + body.length)
  frame.writeUInt32BE(body.length, 0)
  body.copy(frame, HEADER_BYTES)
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
  let held: Buffer = Buffer.alloc(0)
  return {
    get pending() {
      return held.length
    },
    push(chunk) {
      held = held.length === 0 ? Buffer.from(chunk) : Buffer.concat([held, chunk])
      const messages: unknown[] = []
      let offset = 0
      while (held.length - offset >= HEADER_BYTES) {
        const length = held.readUInt32BE(offset)
        if (length > MAX_FRAME_BYTES) {
          throw new FrameError(
            `a frame announces ${length} bytes, over the limit of ${MAX_FRAME_BYTES}`,
          )
        }
        const end = offset + HEADER_BYTES + length
        if (held.length < end) break
        const text = held.toString('utf8', offset + HEADER_BYTES, end)
        try {
          messages.push(JSON.parse(text))
        } catch (cause) {
          throw new FrameError('a frame does not hold JSON', { cause })
        }
        offset = end
      }
      held = offset === 0 ? held : held.subarray(offset)
      return messages
    },
  }
}
