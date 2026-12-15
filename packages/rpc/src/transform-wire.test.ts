// The transform service's wire: frames (a 4-byte big-endian length, then that many bytes of UTF-8
// JSON), the port client against a real service thread, and the pipe client against stand-in calls
// (the real descriptor is in orchestrator's transform-service/pipe-router.test.ts).
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { type MessagePort, MessageChannel as ThreadChannel, Worker } from 'node:worker_threads'
import type { TransformServiceReply, TransformServiceRequest } from '@provino/types'
import { describe, expect, it } from 'provino'
import {
  createFrameDecoder,
  createPipeClient,
  createPortClient,
  encodeFrame,
  FrameError,
  newSignal,
  type PipeIo,
  signalGone,
} from './transform-wire.ts'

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

const key = (filename: string, source: string): TransformServiceRequest => ({
  kind: 'key',
  service: 's',
  filename,
  source,
  instrument: false,
  mode: 'sync',
})

// A service thread: answers a key request with "<filename>:<source length>", and exits (with no
// reply) on the source "die". The signal write is what a real service does after its reply.
const SERVICE = `
const { workerData } = require('node:worker_threads');
workerData.port.on('message', (r) => {
  if (r.kind === 'forget') return;
  if (r.source === 'die') process.exit(0);
  workerData.port.postMessage({ kind: 'key', key: r.filename + ':' + r.source.length });
  Atomics.store(workerData.signal, 0, 1);
  Atomics.notify(workerData.signal, 0);
});`

function startService(port: MessagePort, signal: Int32Array): Worker {
  const service = new Worker(SERVICE, {
    eval: true,
    workerData: { port, signal },
    transferList: [port],
  })
  // What the coordinator does when a service's thread ends.
  service.on('exit', () => signalGone(signal))
  return service
}

describe('createPortClient', () => {
  it('blocks the main thread until a service thread replies', async () => {
    const { port1, port2 } = new ThreadChannel()
    const signal = newSignal()
    const service = startService(port2, signal)
    // The thread is up before the main thread blocks, as a coordinator's services are.
    await once(service, 'online')
    const client = createPortClient({ port: port1, signal, sliceMs: 60_000 })
    expect(client.request(key('/a.ts', 'abc'))).toEqual({ kind: 'key', key: '/a.ts:3' })
    expect(client.request({ kind: 'forget', service: 's', paths: [] })).toEqual({ kind: 'done' })
    expect(client.request(key('/b.ts', ''))).toEqual({ kind: 'key', key: '/b.ts:0' })
    port1.close()
    await service.terminate()
  })

  it('serves a worker thread, and answers unavailable within a slice when the service exits', async () => {
    const { port1, port2 } = new ThreadChannel()
    const signal = newSignal()
    startService(port2, signal)
    const thread = new Worker(
      fileURLToPath(new URL('./test-transform-wire-thread.ts', import.meta.url)),
      {
        // sliceMs is a minute: only the exit's notify can end the wait in time.
        workerData: {
          port: port1,
          signal,
          sliceMs: 60_000,
          requests: [key('/a.ts', 'abc'), key('/b.ts', 'die'), key('/c.ts', 'abc')],
        },
        transferList: [port1],
      },
    )
    const [replies] = (await once(thread, 'message')) as [TransformServiceReply[]]
    expect(replies.map((r) => r.kind)).toEqual(['key', 'unavailable', 'unavailable'])
    expect(replies[0]).toEqual({ kind: 'key', key: '/a.ts:3' })
    await thread.terminate()
  })
})

/** A pipe stand-in: queued reads (a byte chunk, or an error code to throw), and a log of calls. */
function fakeIo(reads: (Buffer | string)[], writeLimit = Number.POSITIVE_INFINITY) {
  const written: Buffer[] = []
  const calls: string[] = []
  let againOnWrite = true
  const io: PipeIo = {
    read(_fd, into) {
      calls.push('read')
      const next = reads.shift()
      if (next === undefined) return 0
      if (typeof next === 'string') throw Object.assign(new Error(next), { code: next })
      next.copy(into)
      return next.length
    },
    write(_fd, from, offset, length) {
      calls.push('write')
      if (againOnWrite) {
        againOnWrite = false
        throw Object.assign(new Error('EAGAIN'), { code: 'EAGAIN' })
      }
      const count = Math.min(length, writeLimit)
      written.push(Buffer.from(from.subarray(offset, offset + count)))
      return count
    },
    sleep() {
      calls.push('sleep')
    },
  }
  return { io, written, calls }
}

describe('createPipeClient', () => {
  it('writes a whole frame, backing off on EAGAIN and finishing partial writes', () => {
    const reply = encodeFrame({ kind: 'done' })
    const { io, written, calls } = fakeIo([reply], 7)
    const client = createPipeClient({ fd: 4, io })
    expect(client.request(key('/a.ts', 'abc'))).toEqual({ kind: 'done' })
    expect(Buffer.concat(written)).toEqual(encodeFrame(key('/a.ts', 'abc')))
    expect(calls.slice(0, 2)).toEqual(['write', 'sleep'])
  })

  it('waits out EAGAIN on a read, and joins a reply that arrives in pieces', () => {
    const reply = encodeFrame({ kind: 'key', key: 'k' })
    const { io, calls } = fakeIo([
      'EAGAIN',
      'EAGAIN',
      reply.subarray(0, 3),
      'EAGAIN',
      reply.subarray(3),
    ])
    const client = createPipeClient({ fd: 4, io })
    expect(client.request(key('/a.ts', ''))).toEqual({ kind: 'key', key: 'k' })
    expect(calls.filter((c) => c === 'sleep').length).toBe(1 + 3)
  })

  it('does not wait for a reply to forget', () => {
    const { io, calls } = fakeIo([])
    const client = createPipeClient({ fd: 4, io })
    expect(client.request({ kind: 'forget', service: 's', paths: ['/a.ts'] })).toEqual({
      kind: 'done',
    })
    expect(calls).not.toContain('read')
  })

  it('reads end of file as unavailable, and stays unavailable without touching the pipe', () => {
    const { io, calls } = fakeIo([])
    const client = createPipeClient({ fd: 4, io })
    expect(client.request(key('/a.ts', '')).kind).toBe('unavailable')
    const before = calls.length
    expect(client.request(key('/b.ts', '')).kind).toBe('unavailable')
    expect(calls.length).toBe(before)
  })

  it('reads a failing write or an unexpected frame as unavailable', () => {
    const broken: PipeIo = {
      read: () => 0,
      write: () => {
        throw Object.assign(new Error('EPIPE'), { code: 'EPIPE' })
      },
      sleep: () => {},
    }
    expect(createPipeClient({ fd: 4, io: broken }).request(key('/a.ts', '')).kind).toBe(
      'unavailable',
    )
    const { io } = fakeIo([encodeFrame({ nope: true })])
    expect(createPipeClient({ fd: 4, io }).request(key('/a.ts', '')).kind).toBe('unavailable')
  })
})

describe('a service that says it is gone, and a thread that stops without saying so', () => {
  const asking = (service: string): TransformServiceRequest => ({
    ...key('/a.ts', 'abc'),
    service,
  })

  it('a service that is unavailable is gone for that service only', () => {
    const { io, written } = fakeIo([
      encodeFrame({ kind: 'unavailable', reason: 'the first service exited' }),
      encodeFrame({ kind: 'done' }),
    ])
    const client = createPipeClient({ fd: 4, io })
    expect(client.request(asking('one')).kind).toBe('unavailable')
    // Another service of the same fork is still asked.
    expect(client.request(asking('two'))).toEqual({ kind: 'done' })
    const frames = written.length
    // The first is answered at once, with no write.
    expect(client.request(asking('one'))).toEqual({
      kind: 'unavailable',
      reason: 'the first service exited',
    })
    expect(written.length).toBe(frames)
  })

  it('a failure of the pipe itself ends every service', () => {
    const garbage = Buffer.concat([Buffer.from([0, 0, 0, 3]), Buffer.from('abc')])
    const { io, written } = fakeIo([garbage])
    const client = createPipeClient({ fd: 4, io })
    expect(client.request(asking('one')).kind).toBe('unavailable')
    const frames = written.length
    expect(client.request(asking('two')).kind).toBe('unavailable')
    expect(written.length).toBe(frames)
  })

  it('a thread that stops beating and never replies is treated as gone after the deadline', async () => {
    const { port1, port2 } = new ThreadChannel()
    const signal = newSignal()
    // Blocks inside its handler for good: no reply, no exit event the waiter could hear, no beat.
    const stuck = new Worker(
      `const { workerData } = require('node:worker_threads');
workerData.port.on('message', () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20000) })`,
      { eval: true, workerData: { port: port2 }, transferList: [port2] },
    )
    await once(stuck, 'online')
    const client = createPortClient({ port: port1, signal, sliceMs: 20, deadlineMs: 200 })
    const reply = client.request(key('/a.ts', 'abc'))
    expect(reply.kind).toBe('unavailable')
    expect(reply.kind === 'unavailable' && reply.reason).toMatch(/stopped answering/)
    // And every later request is answered at once.
    const again = performance.now()
    expect(client.request(key('/b.ts', 'abc')).kind).toBe('unavailable')
    expect(performance.now() - again).toBeLessThan(100)
    port1.close()
    await stuck.terminate()
  })

  it('a thread that beats while it works is waited for, however long the deadline is not', async () => {
    const { port1, port2 } = new ThreadChannel()
    const signal = newSignal()
    const slow = new Worker(
      `const { workerData } = require('node:worker_threads');
const { port, signal } = workerData;
port.on('message', (r) => {
  const beat = setInterval(() => Atomics.add(signal, 1, 1), 30);
  setTimeout(() => {
    clearInterval(beat);
    port.postMessage({ kind: 'key', key: 'slow' });
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
  }, 500);
});`,
      { eval: true, workerData: { port: port2, signal }, transferList: [port2] },
    )
    await once(slow, 'online')
    const client = createPortClient({ port: port1, signal, sliceMs: 20, deadlineMs: 200 })
    expect(client.request(key('/a.ts', 'abc'))).toEqual({ kind: 'key', key: 'slow' })
    port1.close()
    await slow.terminate()
  })
})
