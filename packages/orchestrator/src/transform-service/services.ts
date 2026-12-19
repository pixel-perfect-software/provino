// The transform services of a run (D305): a pool of threads in this process per distinct transform
// setup (D314: one to start, more while transforms queue, `pool.ts`), each thread loading the
// project's transformers once and transforming for every worker. This file starts them, gives each
// worker its channels (a port and a shared integer to the setup's first thread for a thread or the
// inline worker, a routed pipe through the pool for a fork), tells the run when one stops, and ends
// them.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Duplex } from 'node:stream'
import {
  MessageChannel as ChannelPair,
  type MessagePort,
  Worker,
  type WorkerOptions,
} from 'node:worker_threads'
import {
  describeProjectTransformSetup,
  envDigest,
  type ProjectTransformClient,
} from '@provino/loader'
import { createPortClient, newSignal, routeByService, signalGone, unavailable } from '@provino/rpc'
import type {
  SerializedLoaderConfig,
  TransformServiceClient,
  TransformServiceReply,
  TransformServiceRequest,
} from '@provino/types'
import type { TransformChannelSource, TransformWorkerChannels } from '../transport/shared.ts'
import { routeTransformPipe } from './pipe-router.ts'
import {
  createServicePool,
  type DispatchOut,
  type PoolThread,
  type PoolThreadEvents,
  poolCapFor,
  type ServicePool,
} from './pool.ts'
import type { ServiceSpec } from './specs.ts'
import type {
  ServiceThreadIn,
  ServiceThreadInit,
  ServiceThreadOut,
  ServiceThreadStats,
} from './thread.ts'

/**
 * Options of {@link startTransformServices}.
 * @internal
 */
export interface TransformServicesOptions {
  /** The thread's entry module, as a URL. */
  readonly entry: string | URL
  /** Where a service's own output and its stop go. */
  readonly stderr: NodeJS.WritableStream
  /** One line for each service that stops before the run ends. */
  readonly onWarning: (message: string) => void
  /**
   * What every worker is given on top of this process's environment. The thread is started with it,
   * so its keys read the variables a worker's do, and a kept thread is taken again only while those
   * variables have the values it started under.
   */
  readonly env?: Readonly<Record<string, string>>
  /**
   * The run's workers: a setup's pool grows to a third of them in threads, at least one. Default 1,
   * one thread per setup.
   */
  readonly maxWorkers?: number
  /** Makes a thread's `Worker`, for a test that watches it; default `new Worker`. */
  readonly createWorker?: (entry: URL, options: WorkerOptions) => Worker
}

/**
 * What a service did, for a test.
 * @internal
 */
export interface TransformServiceReport extends ServiceThreadStats {
  readonly label: string
  readonly fingerprint: string
  /** How many threads the setup has started. */
  readonly threads: number
}

/**
 * The run's services.
 * @internal
 */
export interface TransformServices extends TransformChannelSource {
  /** How many services are running. */
  readonly size: number
  /**
   * What the coordinator's own loaders (a global setup, an obsolete-snapshot resolver, the untested
   * files of a coverage run) are given for a project's loader config: they block this thread while
   * they wait. `undefined` for a project with no transform rules.
   */
  clientFor(config: SerializedLoaderConfig): ProjectTransformClient | undefined
  /** The files changed: every thread of every service drops what it remembers about files. */
  forget(paths: readonly string[]): void
  /**
   * The answer to `request` from the setup its `service` names, on whichever of its threads is
   * idle first: the path a fork's pipe takes. `null` for a `forget`, which reaches every thread.
   */
  serve(
    request: TransformServiceRequest,
  ): TransformServiceReply | Promise<TransformServiceReply> | null
  /**
   * Makes sure each of `specs` has a service that matches what is on disk and in the environment now
   * (a watch run's), starts the ones that don't (a setup a first run had no file for, a setup whose
   * dependencies, configuration or environment variables changed since its thread started), and
   * gives every service the files its walk starts from. Resolves with how many it started: a worker
   * made before has no channel to a new service, so the caller retires the workers it has.
   */
  ensure(specs: readonly ServiceSpec[]): Promise<number>
  report(): Promise<readonly TransformServiceReport[]>
  /**
   * Ends this run's hearing of its services: their output goes nowhere and a stop is not reported.
   * No thread is stopped: they are kept for the process, so a later run in it can take them, and
   * one that a session replaced stays idle and is never asked again.
   */
  close(): Promise<void>
}

/** A thread of a setup's pool. */
interface ServiceThread {
  readonly worker: Worker
  readonly statsWaiters: Map<number, (stats: ServiceThreadStats) => void>
}

interface Running {
  readonly spec: ServiceSpec
  /** The setup's first thread: it walks ahead of the workers and holds their direct channels. */
  readonly primary: ServiceThread
  /** Every thread of the setup, the first included; none is ever closed. */
  readonly threads: ServiceThread[]
  /** Where each request is sent: an idle thread, or a new one while requests queue. */
  readonly pool: ServicePool
  readonly fingerprint: string
  /** The key this thread is kept under: its setup, its directory, what its keys read and its environment. */
  readonly keptKey: string
  readonly signals: Set<Int32Array>
  /** Who hears of this thread's stop: the run that has it now (a later run may take it over). */
  readonly owner: { options: TransformServicesOptions; closing: boolean }
  stopped: boolean
}

/**
 * The setups this process has started threads for, by setup, directory, dependency generation, what
 * the setup's keys read and the environment those variables have. A run that ends leaves its threads
 * running (unref'd, so they never hold the process): a native addon a transformer loads
 * (`@swc/core`) crashes when the thread that loaded it first exits and another thread then loads
 * it, so a thread that may have loaded one is never closed while the process lives. A process that
 * runs more than once (a watch session, a test that calls `run()`, a library caller) takes the
 * threads it has when the setup is as it was; a setup whose lockfile, `package.json`, transformer
 * versions, configuration files or environment changed gets new ones beside the old, which are told
 * to stop walking and are never asked again. A thread ends with the process, or when its
 * transformer exits it.
 */
const kept = new Map<string, Running>()

/** The directory the hosted entries of projects with no transform cache go to, once per process. */
let processHostedDir: string | undefined
function hostedDirWithoutCache(): string {
  if (processHostedDir === undefined) {
    const dir = mkdtempSync(join(tmpdir(), 'provino-hosted-'))
    processHostedDir = dir
    process.once('exit', () => rmSync(dir, { recursive: true, force: true }))
  }
  return processHostedDir
}

const NO_STATS: ServiceThreadStats = { loads: 0, transforms: 0, prefetched: 0, onDemand: 0 }

interface ThreadHandlers {
  ready(fingerprint: string): void
  none(): void
  stopped(reason: string): void
  /** Whether an error the thread throws is still the run's to hear. */
  hears(): boolean
}

/** Starts one thread of a setup. Its own output is the run's stderr, where a worker's goes. */
function spawnThread(
  owner: Running['owner'],
  init: ServiceThreadInit,
  env: Readonly<Record<string, string | undefined>>,
  on: ThreadHandlers,
): ServiceThread {
  const { entry, createWorker = (url, options) => new Worker(url, options) } = owner.options
  const worker = createWorker(typeof entry === 'string' ? new URL(entry) : entry, {
    workerData: init,
    env: { ...env },
  })
  const thread: ServiceThread = { worker, statsWaiters: new Map() }
  worker.on('error', (error: Error) => {
    if (on.hears()) owner.options.stderr.write(`${error.stack ?? error.message}\n`)
  })
  worker.once('exit', (code) => {
    for (const waiter of thread.statsWaiters.values()) waiter(NO_STATS)
    thread.statsWaiters.clear()
    on.stopped(`exit code ${code}`)
  })
  worker.on('message', (message: ServiceThreadOut) => {
    switch (message.kind) {
      case 'ready':
        on.ready(message.fingerprint)
        return
      case 'none':
        on.none()
        return
      case 'failed':
        owner.options.stderr.write(
          `Provino: the transform service could not start: ${message.message}\n`,
        )
        return
      case 'output':
        // A transformer's own output is the run's stderr, where a worker's goes.
        if (!owner.closing) owner.options.stderr.write(message.text)
        return
      case 'stats':
        thread.statsWaiters.get(message.id)?.(message.stats)
        thread.statsWaiters.delete(message.id)
        return
    }
  })
  return thread
}

/**
 * A new channel to `thread`: the thread gets one end, the caller the other (`unref`'d: a port that
 * is waited on with `Atomics` or read at will never holds the process). With `dispatch` it is the
 * pool's channel, whose replies and demotions go to those events.
 */
function attachChannel(
  thread: ServiceThread,
  signals: Set<Int32Array>,
  dispatch?: PoolThreadEvents,
): { readonly port: MessagePort; readonly signal: Int32Array } {
  const { port1, port2 } = new ChannelPair()
  const signal = newSignal()
  signals.add(signal)
  const attach: ServiceThreadIn = {
    kind: 'attach',
    port: port1,
    signal,
    ...(dispatch === undefined ? {} : { dispatch: true }),
  }
  thread.worker.postMessage(attach, [port1])
  if (dispatch !== undefined) {
    port2.on('message', (out: DispatchOut) => {
      if (out.kind === 'demoted') dispatch.demoted(out.rules)
      else dispatch.reply(out.id, out.reply)
    })
  }
  port2.unref()
  return { port: port2, signal }
}

function startOne(
  spec: ServiceSpec,
  hostedDir: string,
  keptKey: string,
  env: Readonly<Record<string, string | undefined>>,
  owner: Running['owner'],
  cap: number,
): Promise<Running | null> {
  const init: ServiceThreadInit = {
    root: spec.root,
    config: spec.config,
    hostedDir,
    priority: spec.priority,
    ...(spec.coverage === undefined ? {} : { coverage: spec.coverage }),
  }
  // Another thread of the setup answers only what the pool sends it.
  const extra: ServiceThreadInit = { ...init, priority: [], prefetch: false }
  return new Promise((resolve) => {
    let running: Running | undefined
    let settled = false
    const settle = (value: Running | null): void => {
      if (settled) return
      settled = true
      resolve(value)
    }
    // Any thread of the setup that stops stops the setup: its waiters are answered `unavailable`
    // and the workers transform on their own.
    const stop = (reason: string): void => {
      if (running !== undefined) {
        if (running.stopped) return
        running.stopped = true
        for (const signal of running.signals) signalGone(signal)
        running.pool.stop(reason)
      }
      if (kept.get(keptKey) === running) kept.delete(keptKey)
      if (!owner.closing) {
        owner.options.onWarning(
          `the transform service for ${spec.label} stopped (${reason}); workers transform on their own for this run.`,
        )
      }
      settle(null)
    }
    const hears = (): boolean => !settled || running?.stopped === false
    const primary = spawnThread(owner, init, env, {
      ready(fingerprint) {
        const signals = new Set<Int32Array>()
        const threads: ServiceThread[] = [primary]
        const toPool = (thread: ServiceThread, events: PoolThreadEvents): PoolThread => {
          const { port } = attachChannel(thread, signals, events)
          return { send: (message) => port.postMessage(message) }
        }
        const pool = createServicePool({
          cap,
          // The first thread is ready now: its `ready` is what started the pool.
          first: (events) => toPool(primary, events),
          start(events) {
            const thread = spawnThread(owner, extra, env, {
              ready: () => events.ready(),
              none: () => stop('another thread of the setup found no transform rules'),
              stopped: stop,
              hears,
            })
            // Never held for its load: a thread still loading when the run ends must not keep the
            // process alive.
            thread.worker.unref()
            threads.push(thread)
            return toPool(thread, events)
          },
        })
        running = {
          spec,
          primary,
          threads,
          pool,
          fingerprint,
          keptKey,
          signals,
          owner,
          stopped: false,
        }
        kept.set(keptKey, running)
        // A thread outlives the run that started it and never holds the process.
        primary.worker.unref()
        settle(running)
      },
      none: () => settle(null),
      stopped: stop,
      hears,
    })
  })
}

/**
 * Starts one service per spec and resolves when each has loaded (or failed to: the run goes on,
 * its workers transform on their own).
 * @internal
 */
export async function startTransformServices(
  specs: readonly ServiceSpec[],
  options: TransformServicesOptions,
): Promise<TransformServices> {
  const owner: Running['owner'] = { options, closing: false }
  const cap = poolCapFor(options.maxWorkers ?? 1)
  // What a worker's environment holds: this process's, under what the pool adds.
  const env: Readonly<Record<string, string | undefined>> = { ...process.env, ...options.env }
  // Where the hosted entries go when the project has no transform cache (`--no-cache`).
  const temp = specs.some((spec) => spec.config.cacheDir === undefined)
    ? hostedDirWithoutCache()
    : undefined

  /**
   * The thread for `spec`: the one this process kept for the same setup, as it is on disk and in the
   * environment now, else a new one.
   */
  async function take(spec: ServiceSpec): Promise<{ running: Running | null; reused: boolean }> {
    const hostedDir = spec.config.cacheDir ?? (temp as string)
    const setup = describeProjectTransformSetup(spec.root, spec.config)
    const keptKey = JSON.stringify([
      spec.key,
      hostedDir,
      setup?.token ?? '',
      envDigest(setup?.envNames ?? [], env),
    ])
    const known = kept.get(keptKey)
    // An older thread of this setup is told to stop walking, and is not asked again: what it has
    // loaded (a Babel config, a transformer's own state) is from before the change.
    for (const other of kept.values()) {
      if (other.spec.key === spec.key && other.keptKey !== keptKey && !other.stopped) {
        const stop: ServiceThreadIn = { kind: 'enqueue', roots: [] }
        other.primary.worker.postMessage(stop)
      }
    }
    if (known !== undefined && !known.stopped) {
      // A thread this process started for the same setup: it walks this run's files now. The run
      // that has it now hears of its output and its stop.
      known.owner.options = options
      known.owner.closing = false
      known.pool.cap = cap
      const message: ServiceThreadIn = { kind: 'enqueue', roots: spec.priority }
      known.primary.worker.postMessage(message)
      return { running: known, reused: true }
    }
    return { running: await startOne(spec, hostedDir, keptKey, env, owner, cap), reused: false }
  }

  const services = new Map<string, Running>()
  /** The service each setup of this run has, by `ServiceSpec.key`. */
  const bySpec = new Map<string, Running>()
  for (const { spec, running } of await Promise.all(
    specs.map(async (spec) => ({ spec, running: (await take(spec)).running })),
  )) {
    if (running === null) continue
    services.set(running.fingerprint, running)
    bySpec.set(spec.key, running)
  }
  const live = (): Running[] => [...services.values()].filter((running) => !running.stopped)
  let nextStatsId = 0

  /** A new channel to the first thread of `running`. */
  function openChannel(running: Running): {
    readonly port: MessagePort
    readonly signal: Int32Array
  } {
    const channel = attachChannel(running.primary, running.signals)
    if (running.stopped) signalGone(channel.signal)
    return channel
  }

  const noCacheDir = temp
  let coordinator: TransformServiceClient | undefined
  function serve(
    request: TransformServiceRequest,
  ): TransformServiceReply | Promise<TransformServiceReply> | null {
    const running = services.get(request.service)
    if (running === undefined) {
      return unavailable(`no transform service is running for ${request.service}`)
    }
    return running.pool.serve(request)
  }
  return {
    get size() {
      return live().length
    },
    channels(): TransformWorkerChannels | undefined {
      const targets = live()
      if (targets.length === 0) return undefined
      return {
        services: targets.map((running) => ({
          service: running.fingerprint,
          ...openChannel(running),
        })),
        ...(noCacheDir === undefined ? {} : { hostedDir: noCacheDir }),
      }
    },
    routePipe(stream: Duplex): () => void {
      return routeTransformPipe({
        stream,
        endpoint: (service) => services.get(service)?.pool,
      })
    },
    serve,
    get hostedDir() {
      return noCacheDir
    },
    clientFor(config) {
      if (config.transform === undefined || config.transform.rules.length === 0) return undefined
      if (coordinator === undefined) {
        const clients = new Map<string, TransformServiceClient>()
        for (const running of live()) {
          clients.set(running.fingerprint, createPortClient(openChannel(running)))
        }
        coordinator = routeByService(clients)
      }
      return { client: coordinator, ...(noCacheDir === undefined ? {} : { hostedDir: noCacheDir }) }
    },
    forget(paths) {
      for (const running of live()) {
        running.pool.forget(paths)
      }
    },
    async ensure(wanted) {
      let started = 0
      await Promise.all(
        wanted.map(async (spec) => {
          const before = bySpec.get(spec.key)
          const { running } = await take(spec)
          if (running === null || running === before) return
          if (before !== undefined) services.delete(before.fingerprint)
          services.set(running.fingerprint, running)
          bySpec.set(spec.key, running)
          started++
        }),
      )
      return started
    },
    async report() {
      const statsOf = (thread: ServiceThread): Promise<ServiceThreadStats> =>
        new Promise((resolve) => {
          const id = nextStatsId++
          thread.worker.ref()
          thread.statsWaiters.set(id, (stats) => {
            thread.worker.unref()
            resolve(stats)
          })
          const message: ServiceThreadIn = { kind: 'stats', id }
          thread.worker.postMessage(message)
        })
      return await Promise.all(
        live().map(async (running): Promise<TransformServiceReport> => {
          const each = await Promise.all(running.threads.map(statsOf))
          const sum = (key: keyof ServiceThreadStats): number =>
            each.reduce((total, stats) => total + stats[key], 0)
          return {
            label: running.spec.label,
            fingerprint: running.fingerprint,
            threads: running.pool.size,
            loads: sum('loads'),
            transforms: sum('transforms'),
            prefetched: sum('prefetched'),
            onDemand: sum('onDemand'),
          }
        }),
      )
    },
    close() {
      // The threads stay (see `kept`); this run just stops hearing of them. A thread another run
      // started and this one took has that run's cell, which now points here.
      owner.closing = true
      for (const running of services.values()) {
        if (running.owner.options === options) running.owner.closing = true
      }
      return Promise.resolve()
    },
  }
}
