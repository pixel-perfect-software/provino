// The worker's blocking clients: the port-and-integer one against a real service thread, the pipe
// one against stand-in calls (the real descriptor is in transform-service/pipe-router.test.ts).
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { type MessagePort, MessageChannel as ThreadChannel, Worker } from 'node:worker_threads'
import type { TransformServiceReply, TransformServiceRequest } from '@provino/types'
import { describe, expect, it } from 'provino'
import {
  createChannelSignal,
  createPipeClient,
  createPortClient,
  type PipeIo,
  signalGone,
} from './transform-client.ts'

/** A frame as the router writes it: a 4-byte big-endian length, then JSON. */
function frameOf(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value))
  const head = Buffer.alloc(4)
  head.writeUInt32BE(body.length)
  return Buffer.concat([head, body])
}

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
    const signal = createChannelSignal()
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
    const signal = createChannelSignal()
    startService(port2, signal)
    const thread = new Worker(
      fileURLToPath(new URL('../../test/fixtures/transform-client-thread.ts', import.meta.url)),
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
    const reply = frameOf({ kind: 'done' })
    const { io, written, calls } = fakeIo([reply], 7)
    const client = createPipeClient({ fd: 4, io })
    expect(client.request(key('/a.ts', 'abc'))).toEqual({ kind: 'done' })
    expect(Buffer.concat(written)).toEqual(frameOf(key('/a.ts', 'abc')))
    expect(calls.slice(0, 2)).toEqual(['write', 'sleep'])
  })

  it('waits out EAGAIN on a read, and joins a reply that arrives in pieces', () => {
    const reply = frameOf({ kind: 'key', key: 'k' })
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
    const { io } = fakeIo([frameOf({ nope: true })])
    expect(createPipeClient({ fd: 4, io }).request(key('/a.ts', '')).kind).toBe('unavailable')
  })
})
