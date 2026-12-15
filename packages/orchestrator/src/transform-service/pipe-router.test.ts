// The pipe channel end to end: a real fork with an extra stdio pipe makes blocking requests on its
// main thread and the coordinator's router answers them, including frames over 64 KiB.
import { type ChildProcess, fork } from 'node:child_process'
import { once } from 'node:events'
import type { Duplex } from 'node:stream'
import { fileURLToPath } from 'node:url'
import type { TransformServiceReply, TransformServiceRequest } from '@provino/types'
import { afterEach, describe, expect, it } from 'provino'
import { type PipeEndpoint, routeTransformPipe } from './pipe-router.ts'

const child = fileURLToPath(
  new URL('../../test/fixtures/transform-client-child.ts', import.meta.url),
)
const children: ChildProcess[] = []
afterEach(() => {
  for (const c of children.splice(0)) c.kill('SIGKILL')
})

interface Answer {
  readonly replies: TransformServiceReply[]
  readonly eagain: number
}

async function start(): Promise<{ proc: ChildProcess; pipe: Duplex }> {
  const proc = fork(child, [], {
    execArgv: process.execArgv,
    stdio: ['ignore', 'inherit', 'inherit', 'ipc', 'pipe'],
  })
  children.push(proc)
  await once(proc, 'message')
  return { proc, pipe: proc.stdio[4] as Duplex }
}

async function ask(proc: ChildProcess, requests: TransformServiceRequest[]): Promise<Answer> {
  const answered = once(proc, 'message')
  proc.send({ requests })
  return (await answered)[0] as Answer
}

const seen: TransformServiceRequest[] = []
const service: PipeEndpoint = {
  serve(request) {
    seen.push(request)
    switch (request.kind) {
      case 'key':
        return Promise.resolve({ kind: 'key', key: `${request.filename}:${request.source.length}` })
      case 'transform':
        return Promise.resolve({
          kind: 'threw',
          isError: true,
          name: 'TypeError',
          message: request.source,
        })
      case 'forget':
        return null
      default:
        return { kind: 'ready' as const, loads: [], envDelta: {} }
    }
  },
}
const endpoint = (name: string): PipeEndpoint | undefined => (name === 'svc' ? service : undefined)

describe('the transform pipe, over a real fork', () => {
  it('answers blocking requests on the child main thread, frames over 64 KiB included', async () => {
    const { proc, pipe } = await start()
    const stop = routeTransformPipe({ stream: pipe, endpoint })
    const big = 'é'.repeat(200_000)
    const answer = await ask(proc, [
      { kind: 'ready', service: 'svc' },
      {
        kind: 'key',
        service: 'svc',
        filename: '/a.ts',
        source: 'x',
        instrument: false,
        mode: 'sync',
      },
      { kind: 'forget', service: 'svc', paths: ['/a.ts'] },
      {
        kind: 'transform',
        service: 'svc',
        filename: '/b.ts',
        source: big,
        instrument: true,
        key: null,
        mode: 'sync',
      },
      {
        kind: 'key',
        service: 'svc',
        filename: '/c.ts',
        source: big,
        instrument: false,
        mode: 'sync',
      },
    ])
    expect(answer.replies).toEqual([
      { kind: 'ready', loads: [], envDelta: {} },
      { kind: 'key', key: '/a.ts:1' },
      { kind: 'done' },
      { kind: 'threw', isError: true, name: 'TypeError', message: big },
      { kind: 'key', key: '/c.ts:200000' },
    ])
    stop()
  })

  it('answers unavailable for a service the run does not know', async () => {
    const { proc, pipe } = await start()
    routeTransformPipe({ stream: pipe, endpoint })
    const answer = await ask(proc, [{ kind: 'ready', service: 'other' }])
    expect(answer.replies[0]?.kind).toBe('unavailable')
  })

  it('answers unavailable when the endpoint throws', async () => {
    const { proc, pipe } = await start()
    routeTransformPipe({
      stream: pipe,
      endpoint: () => ({
        serve() {
          throw new Error('boom')
        },
      }),
    })
    const answer = await ask(proc, [{ kind: 'ready', service: 'svc' }])
    expect(answer.replies[0]).toEqual({
      kind: 'unavailable',
      reason: 'the transform service failed (boom)',
    })
  })

  it('reads end of file as unavailable when the coordinator end is closed', async () => {
    const { proc, pipe } = await start()
    pipe.destroy()
    const answer = await ask(proc, [
      { kind: 'ready', service: 'svc' },
      { kind: 'ready', service: 'svc' },
    ])
    expect(answer.replies.map((r) => r.kind)).toEqual(['unavailable', 'unavailable'])
  })
})
