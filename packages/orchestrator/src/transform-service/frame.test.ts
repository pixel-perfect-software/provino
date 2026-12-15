// The transform service's wire frames: a 4-byte big-endian length, then that many bytes of UTF-8 JSON.
import { describe, expect, it } from 'provino'
import { createFrameDecoder, encodeFrame, FrameError } from './frame.ts'

describe('encodeFrame', () => {
  it('prefixes the JSON with its byte length', () => {
    const frame = encodeFrame({ kind: 'forget', service: 'é' })
    const json = JSON.stringify({ kind: 'forget', service: 'é' })
    expect(frame.readUInt32BE(0)).toBe(Buffer.byteLength(json))
    expect(frame.subarray(4).toString('utf8')).toBe(json)
  })
})

describe('createFrameDecoder', () => {
  it('yields nothing for a partial frame and the message once it is whole', () => {
    const frame = encodeFrame({ kind: 'done' })
    const decoder = createFrameDecoder()
    expect(decoder.push(frame.subarray(0, 2))).toEqual([])
    expect(decoder.push(frame.subarray(2, frame.length - 1))).toEqual([])
    expect(decoder.push(frame.subarray(frame.length - 1))).toEqual([{ kind: 'done' }])
    expect(decoder.pending).toBe(0)
  })

  it('yields several frames from one chunk, in order, and keeps the tail', () => {
    const a = encodeFrame({ n: 1 })
    const b = encodeFrame({ n: 2 })
    const c = encodeFrame({ n: 3 })
    const decoder = createFrameDecoder()
    expect(decoder.push(Buffer.concat([a, b, c.subarray(0, 3)]))).toEqual([{ n: 1 }, { n: 2 }])
    expect(decoder.pending).toBe(3)
    expect(decoder.push(c.subarray(3))).toEqual([{ n: 3 }])
  })

  it('splits a multi-byte character across chunks without corrupting it', () => {
    const frame = encodeFrame({ text: 'é€😀'.repeat(50) })
    const decoder = createFrameDecoder()
    const out: unknown[] = []
    for (let i = 0; i < frame.length; i += 5) out.push(...decoder.push(frame.subarray(i, i + 5)))
    expect(out).toEqual([{ text: 'é€😀'.repeat(50) }])
  })

  it('carries a frame larger than 64 KiB across many chunks', () => {
    const big = 'x'.repeat(300_000)
    const frame = encodeFrame({ source: big })
    const decoder = createFrameDecoder()
    const out: unknown[] = []
    for (let i = 0; i < frame.length; i += 65_536) {
      out.push(...decoder.push(frame.subarray(i, i + 65_536)))
    }
    expect(out).toEqual([{ source: big }])
  })

  it('throws a FrameError for a body that is not JSON', () => {
    const body = Buffer.from('{nope')
    const header = Buffer.alloc(4)
    header.writeUInt32BE(body.length)
    expect(() => createFrameDecoder().push(Buffer.concat([header, body]))).toThrow(FrameError)
  })

  it('throws a FrameError for a length above the limit before reading the body', () => {
    const header = Buffer.alloc(4)
    header.writeUInt32BE(0xffff_ffff)
    expect(() => createFrameDecoder().push(header)).toThrow(FrameError)
  })
})
