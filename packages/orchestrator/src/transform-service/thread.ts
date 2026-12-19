// The transform service's thread (D305): loads one project's transformers, once, and answers the
// workers' requests on the ports the coordinator attaches. A worker's request is always answered
// before the next piece of prefetch work: `step` runs from `setImmediate`, so a message that arrived
// meanwhile is served first. A setup may have several such threads (D314, `pool.ts`): the first
// walks ahead of the workers, the others only answer what the pool sends them.

import { setImmediate as later } from 'node:timers'
import { type MessagePort, parentPort, workerData } from 'node:worker_threads'
import { createProjectTransformService, type ProjectTransformServiceOptions } from '@provino/loader'
import { signalBeat, signalGone, signalReply } from '@provino/rpc'
import type {
  SerializedCoverageConfig,
  SerializedLoaderConfig,
  TransformServiceReply,
  TransformServiceRequest,
} from '@provino/types'
import type { DispatchOut, PoolMessage } from './pool.ts'

/**
 * What the coordinator starts the thread with (`workerData`).
 * @internal
 */
export interface ServiceThreadInit {
  readonly root: string
  readonly config: SerializedLoaderConfig
  readonly hostedDir: string
  readonly priority: readonly string[]
  readonly coverage?: SerializedCoverageConfig
  /** `false` for a thread that only answers the pool: it walks nothing ahead of the workers. */
  readonly prefetch?: boolean
}

/**
 * What the thread tells the coordinator.
 * @internal
 */
export type ServiceThreadOut =
  | { readonly kind: 'ready'; readonly fingerprint: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'failed'; readonly message: string }
  /** Text the thread wrote to its stdout or stderr: the coordinator prints it on the run's stderr. */
  | { readonly kind: 'output'; readonly text: string }
  | { readonly kind: 'stats'; readonly id: number; readonly stats: ServiceThreadStats }

/**
 * What a service did.
 * @internal
 */
export interface ServiceThreadStats {
  readonly loads: number
  readonly transforms: number
  readonly prefetched: number
  readonly onDemand: number
}

/**
 * What the coordinator sends the thread besides the workers' requests.
 * @internal
 */
export type ServiceThreadIn =
  | {
      readonly kind: 'attach'
      readonly port: MessagePort
      readonly signal: Int32Array
      /**
       * The pool's channel: its requests carry ids (a thread answers up to two at once, and a
       * promise may settle out of order), and it also carries the setup's demotions both ways, in
       * order with the requests, so a demotion this thread makes is told before the reply that made
       * it.
       */
      readonly dispatch?: boolean
    }
  | { readonly kind: 'enqueue'; readonly roots: readonly string[] }
  | { readonly kind: 'stats'; readonly id: number }

const port = parentPort
if (port === null) throw new TypeError('The transform service must run in a worker thread')
const init = workerData as ServiceThreadInit

// The thread's output goes to the coordinator as messages, not through Node's piped stdio: a worker
// whose stdio is piped keeps the process alive after `unref`, and the threads outlive a run.
for (const stream of [process.stdout, process.stderr]) {
  Object.defineProperty(stream, 'write', {
    configurable: true,
    value(chunk: string | Uint8Array, ...rest: unknown[]): boolean {
      const out: ServiceThreadOut = {
        kind: 'output',
        text: typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
      }
      port.postMessage(out)
      const done = rest.find((value) => typeof value === 'function')
      if (typeof done === 'function') done()
      return true
    },
  })
}

const attached: { readonly port: MessagePort; readonly signal: Int32Array }[] = []
/** The pool's channel, once attached: where this thread's demotions go. */
let dispatch: MessagePort | undefined
/** Rules demoted before the pool's channel was attached (the first thread's walk starts first). */
const demotedEarly: number[] = []
function tellDemoted(rules: readonly number[]): void {
  const out: DispatchOut = { kind: 'demoted', rules }
  dispatch?.postMessage(out)
}
// A waiter that blocks its own event loop (an inline worker, the coordinator's loaders) can't hear
// this thread exit, so the thread says it lives: a counter in each channel's shared integers, bumped
// by a timer while idle and at every step and request. A transformer call holds the thread (and the
// timer) for one file at most, which is what the waiter's deadline allows for.
const BEAT_INTERVAL_MS = 200
function beat(): void {
  for (const { signal } of attached) signalBeat(signal)
}
setInterval(beat, BEAT_INTERVAL_MS).unref()
// A transformer that calls `process.exit` ends only this thread, and the coordinator can't wake a
// waiter that blocks its own main thread (an inline worker), so the thread does it itself. A native
// crash is not covered: it ends the process.
process.on('exit', () => {
  for (const { signal } of attached) signalGone(signal)
})

// The workers' own coverage pieces: the service's filter is theirs, and its record probe has the
// instrumenter's name their pipelines' fingerprints hold. Loaded only for an Istanbul run, so a
// thread of any other run loads no coverage file.
let coverage: ProjectTransformServiceOptions['coverage']
if (init.coverage !== undefined && init.coverage.provider === 'istanbul') {
  const node = await import('@provino/coverage/node')
  const { istanbulInstrumenter } = await node.loadInstrumenter()
  coverage = {
    shouldInstrument: node.createCoverageFilter(init.coverage),
    instrumenter: istanbulInstrumenter({ coverageVariable: '__coverage__' }),
  }
}

let service: Awaited<ReturnType<typeof createProjectTransformService>>
try {
  service = await createProjectTransformService(init.root, init.config, {
    hostedDir: init.hostedDir,
    priority: init.priority,
    ...(coverage === undefined ? {} : { coverage }),
    ...(init.prefetch === false ? { prefetch: false } : {}),
    onDemote(rule) {
      if (dispatch === undefined) demotedEarly.push(rule)
      else tellDemoted([rule])
    },
  })
} catch (error) {
  const out: ServiceThreadOut = {
    kind: 'failed',
    message: error instanceof Error ? error.message : String(error),
  }
  port.postMessage(out)
  process.exit(1)
}
if (service === null) {
  const out: ServiceThreadOut = { kind: 'none' }
  port.postMessage(out)
  process.exit(0)
}
const running = service
const ready: ServiceThreadOut = { kind: 'ready', fingerprint: running.fingerprint }
port.postMessage(ready)

let scheduled = false
const walks = init.prefetch !== false
function schedule(): void {
  if (scheduled || !walks) return
  scheduled = true
  later(() => {
    scheduled = false
    let more = false
    try {
      more = running.step()
    } catch {
      // Prefetch is a head start: what it can't do a worker's request does.
    }
    beat()
    if (more) schedule()
  })
}

const gone = (error: unknown): TransformServiceReply => ({
  kind: 'unavailable',
  reason: `the transform service failed (${error instanceof Error ? error.message : String(error)})`,
})

function answer(
  signal: Int32Array,
  request: TransformServiceRequest,
  post: (reply: TransformServiceReply) => void,
): void {
  beat()
  const send = (reply: TransformServiceReply): void => {
    post(reply)
    signalReply(signal)
  }
  let result: ReturnType<typeof running.serve>
  try {
    result = running.serve(request)
  } catch (error) {
    if (request.kind !== 'forget') send(gone(error))
    return
  }
  if (result === null) return
  if (result instanceof Promise) {
    result.then(send, (error: unknown) => {
      send(gone(error))
    })
  } else {
    send(result)
  }
}

port.on('message', (message: ServiceThreadIn) => {
  switch (message.kind) {
    case 'attach': {
      const { port: channel, signal } = message
      attached.push({ port: channel, signal })
      signalBeat(signal)
      if (message.dispatch !== true) {
        channel.on('message', (request: TransformServiceRequest) => {
          answer(signal, request, (reply) => channel.postMessage(reply))
          schedule()
        })
        return
      }
      dispatch = channel
      if (demotedEarly.length > 0) tellDemoted(demotedEarly.splice(0))
      channel.on('message', (sent: PoolMessage) => {
        switch (sent.kind) {
          case 'demote':
            running.demote(sent.rules)
            return
          case 'forget':
            answer(
              signal,
              { kind: 'forget', service: running.fingerprint, paths: sent.paths },
              () => {},
            )
            return
          case 'request':
            answer(signal, sent.request, (reply) => {
              const out: DispatchOut = { kind: 'reply', id: sent.id, reply }
              channel.postMessage(out)
            })
            schedule()
            return
        }
      })
      return
    }
    case 'enqueue':
      running.enqueue(message.roots)
      schedule()
      return
    case 'stats': {
      const out: ServiceThreadOut = {
        kind: 'stats',
        id: message.id,
        stats: {
          loads: running.stats.loads,
          transforms: running.stats.transforms,
          prefetched: running.stats.prefetched,
          onDemand: running.stats.onDemand,
        },
      }
      port.postMessage(out)
      return
    }
  }
})
schedule()
