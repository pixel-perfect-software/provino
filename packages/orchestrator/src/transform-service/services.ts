// The transform services of a run (D305): one thread in this process per distinct transform setup,
// each loading the project's transformers once and transforming for every worker. This file starts
// them, gives each worker its channels (a port and a shared integer for a thread or the inline
// worker, a routed pipe for a fork), tells the run when one stops, and ends them.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Duplex } from 'node:stream'
import { MessageChannel as ChannelPair, type MessagePort, Worker } from 'node:worker_threads'
import {
  describeProjectTransformSetup,
  envDigest,
  type ProjectTransformClient,
} from '@provino/loader'
import type {
  SerializedCoverageConfig,
  SerializedLoaderConfig,
  TransformServiceClient,
  TransformServiceReply,
  TransformServiceRequest,
} from '@provino/types'
import type { TransformChannelSource, TransformWorkerChannels } from '../transport/shared.ts'
import { createBlockingPortClient, newSignal, routeByService, signalGone } from './channel.ts'
import { type PipeEndpoint, routeTransformPipe } from './pipe-router.ts'
import type {
  ServiceThreadIn,
  ServiceThreadInit,
  ServiceThreadOut,
  ServiceThreadStats,
} from './thread.ts'

/**
 * What one service is started for.
 * @internal
 */
export interface ServiceSpec {
  /** What makes two projects one setup: the same transform, loader config and root. */
  readonly key: string
  /** Names the project in a warning. */
  readonly label: string
  readonly root: string
  readonly config: SerializedLoaderConfig
  /** The files the run loads first, in the order the workers ask for them. */
  readonly priority: readonly string[]
  readonly coverage?: SerializedCoverageConfig
}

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
}

/**
 * What a service did, for a test.
 * @internal
 */
export interface TransformServiceReport extends ServiceThreadStats {
  readonly label: string
  readonly fingerprint: string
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
  /** The files changed: every service drops what it remembers about files. */
  forget(paths: readonly string[]): void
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
   * The threads stay (they are kept for the process), so a later run in it can take them.
   */
  close(): Promise<void>
}

interface Running {
  readonly spec: ServiceSpec
  readonly worker: Worker
  readonly fingerprint: string
  /** The key this thread is kept under: its setup, its directory, what its keys read and its environment. */
  readonly keptKey: string
  readonly signals: Set<Int32Array>
  /** Replies waiting for a fork's pipe, answered `unavailable` if the service stops first. */
  readonly pending: Set<(reply: TransformServiceReply) => void>
  /** Who hears of this thread's stop: the run that has it now (a later run may take it over). */
  readonly owner: { options: TransformServicesOptions; closing: boolean }
  stopped: boolean
  statsWaiters: Map<number, (stats: ServiceThreadStats) => void>
}

/**
 * The threads this process has started, by setup, directory, dependency generation, what the setup's
 * keys read and the environment those variables have. A run that ends leaves its threads running
 * (unref'd, so they never hold the process): a native addon a transformer loads (`@swc/core`)
 * crashes when the thread that loaded it first exits and another thread then loads it, so a thread
 * that may have loaded one is never closed while the process lives. A process that runs more than
 * once (a watch session, a test that calls `run()`, a library caller) takes the thread it has when
 * the setup is as it was; a setup whose lockfile, `package.json`, transformer versions,
 * configuration files or environment changed gets a new thread beside the old one, which is told to
 * stop walking and is never asked again. A thread ends with the process, or when its transformer
 * exits it.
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

const unavailable = (reason: string): TransformServiceReply => ({ kind: 'unavailable', reason })

function startOne(
  spec: ServiceSpec,
  hostedDir: string,
  keptKey: string,
  env: Readonly<Record<string, string | undefined>>,
  owner: Running['owner'],
): Promise<Running | null> {
  const { options } = owner
  const init: ServiceThreadInit = {
    root: spec.root,
    config: spec.config,
    hostedDir,
    priority: spec.priority,
    ...(spec.coverage === undefined ? {} : { coverage: spec.coverage }),
  }
  const worker = new Worker(
    typeof options.entry === 'string' ? new URL(options.entry) : options.entry,
    { workerData: init, env: { ...env } },
  )
  // A transformer's own output is the run's stderr, where a worker's goes.
  return new Promise((resolve) => {
    let running: Running | undefined
    let settled = false
    const stop = (reason: string): void => {
      if (running !== undefined) {
        running.stopped = true
        for (const signal of running.signals) signalGone(signal)
        for (const answer of running.pending) answer(unavailable(reason))
        running.pending.clear()
        for (const waiter of running.statsWaiters.values()) {
          waiter({ loads: 0, transforms: 0, prefetched: 0, onDemand: 0 })
        }
      }
      if (kept.get(keptKey) === running) kept.delete(keptKey)
      if (!owner.closing) {
        owner.options.onWarning(
          `the transform service for ${spec.label} stopped (${reason}); workers transform on their own for this run.`,
        )
      }
      if (!settled) {
        settled = true
        resolve(null)
      }
    }
    worker.on('error', (error: Error) => {
      if (!settled || running?.stopped === false)
        owner.options.stderr.write(`${error.stack ?? error.message}\n`)
    })
    worker.once('exit', (code) => stop(`exit code ${code}`))
    worker.on('message', (message: ServiceThreadOut) => {
      if (message.kind === 'ready') {
        running = {
          spec,
          worker,
          fingerprint: message.fingerprint,
          keptKey,
          signals: new Set(),
          pending: new Set(),
          owner,
          stopped: false,
          statsWaiters: new Map(),
        }
        settled = true
        kept.set(keptKey, running)
        // A thread outlives the run that started it and never holds the process.
        worker.unref()
        resolve(running)
      } else if (message.kind === 'none') {
        settled = true
        resolve(null)
      } else if (message.kind === 'failed') {
        owner.options.stderr.write(
          `Provino: the transform service could not start: ${message.message}\n`,
        )
      } else if (message.kind === 'output') {
        // A transformer's own output is the run's stderr, where a worker's goes.
        if (!owner.closing) owner.options.stderr.write(message.text)
      } else if (message.kind === 'stats') {
        running?.statsWaiters.get(message.id)?.(message.stats)
        running?.statsWaiters.delete(message.id)
      }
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
        other.worker.postMessage(stop)
      }
    }
    if (known !== undefined && !known.stopped) {
      // A thread this process started for the same setup: it walks this run's files now. The run
      // that has it now hears of its output and its stop.
      known.owner.options = options
      known.owner.closing = false
      const message: ServiceThreadIn = { kind: 'enqueue', roots: spec.priority }
      known.worker.postMessage(message)
      return { running: known, reused: true }
    }
    return { running: await startOne(spec, hostedDir, keptKey, env, owner), reused: false }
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

  function attach(running: Running, port: MessagePort, signal: Int32Array): void {
    running.signals.add(signal)
    if (running.stopped) signalGone(signal)
    const message: ServiceThreadIn = { kind: 'attach', port, signal }
    running.worker.postMessage(message, [port])
  }

  /** A fork's end of one service: requests over a port the thread answers, one in flight at a time. */
  function pipeEndpoint(running: Running): { endpoint: PipeEndpoint; close(): void } {
    const { port1, port2 } = new ChannelPair()
    const signal = newSignal()
    attach(running, port1, signal)
    const waiting: ((reply: TransformServiceReply) => void)[] = []
    port2.on('message', (reply: TransformServiceReply) => {
      const next = waiting.shift()
      if (next !== undefined) {
        running.pending.delete(next)
        next(reply)
      }
    })
    port2.unref()
    return {
      endpoint: {
        serve(request: TransformServiceRequest) {
          if (running.stopped) return unavailable('the transform service has exited')
          if (request.kind === 'forget') {
            port2.postMessage(request)
            return null
          }
          return new Promise<TransformServiceReply>((resolve) => {
            waiting.push(resolve)
            running.pending.add(resolve)
            port2.postMessage(request)
          })
        },
      },
      close: () => port2.close(),
    }
  }

  const noCacheDir = temp
  let coordinator: TransformServiceClient | undefined
  return {
    get size() {
      return live().length
    },
    channels(): TransformWorkerChannels | undefined {
      const targets = live()
      if (targets.length === 0) return undefined
      return {
        services: targets.map((running) => {
          const { port1, port2 } = new ChannelPair()
          const signal = newSignal()
          attach(running, port1, signal)
          port2.unref()
          return { service: running.fingerprint, port: port2, signal }
        }),
        ...(noCacheDir === undefined ? {} : { hostedDir: noCacheDir }),
      }
    },
    routePipe(stream: Duplex): () => void {
      const ends = new Map<string, ReturnType<typeof pipeEndpoint>>()
      const stop = routeTransformPipe({
        stream,
        endpoint: (service) => {
          const running = services.get(service)
          if (running === undefined) return undefined
          let end = ends.get(service)
          if (end === undefined) {
            end = pipeEndpoint(running)
            ends.set(service, end)
          }
          return end.endpoint
        },
      })
      return () => {
        stop()
        for (const end of ends.values()) end.close()
        ends.clear()
      }
    },
    get hostedDir() {
      return noCacheDir
    },
    clientFor(config) {
      if (config.transform === undefined || config.transform.rules.length === 0) return undefined
      if (coordinator === undefined) {
        const clients = new Map<string, TransformServiceClient>()
        for (const running of live()) {
          const { port1, port2 } = new ChannelPair()
          const signal = newSignal()
          attach(running, port1, signal)
          clients.set(running.fingerprint, createBlockingPortClient(port2, signal))
        }
        coordinator = routeByService(clients)
      }
      return {
        client: coordinator,
        ...(config.cacheDir === undefined && noCacheDir !== undefined
          ? { hostedDir: noCacheDir }
          : {}),
      }
    },
    forget(paths) {
      for (const running of live()) {
        const message: ServiceThreadIn = { kind: 'forget', paths }
        running.worker.postMessage(message)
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
      return await Promise.all(
        live().map(
          (running) =>
            new Promise<TransformServiceReport>((resolve) => {
              const id = nextStatsId++
              running.worker.ref()
              running.statsWaiters.set(id, (stats) => {
                running.worker.unref()
                resolve({ label: running.spec.label, fingerprint: running.fingerprint, ...stats })
              })
              const message: ServiceThreadIn = { kind: 'stats', id }
              running.worker.postMessage(message)
            }),
        ),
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

/** What `serviceSpecsFor` reads of a project of the run. */
export interface ServiceMember {
  readonly name: string
  readonly rootDir: string
  readonly config: {
    readonly loader: SerializedLoaderConfig
    readonly setupFiles: readonly string[]
    readonly setupFilesAfterEnv: readonly string[]
    readonly coverage?: SerializedCoverageConfig | undefined
  }
  /** The project's test files in queue order. */
  readonly files: readonly string[]
}

/**
 * The services a run needs: one for each distinct transform setup among the projects that have
 * transform rules and a file to run. Projects of one setup share it, and its priority is theirs
 * in turn: the setup files, then the test files in queue order.
 * @internal
 */
export function serviceSpecsFor(members: readonly ServiceMember[]): ServiceSpec[] {
  const byKey = new Map<string, ServiceSpec>()
  for (const member of members) {
    const { loader } = member.config
    if ((loader.transform?.rules.length ?? 0) === 0 || member.files.length === 0) continue
    const key = JSON.stringify([member.rootDir, loader])
    const priority = [
      ...member.config.setupFiles,
      ...member.config.setupFilesAfterEnv,
      ...member.files,
    ]
    const known = byKey.get(key)
    byKey.set(
      key,
      known === undefined
        ? {
            key,
            label: member.name,
            root: member.rootDir,
            config: loader,
            priority,
            ...(member.config.coverage === undefined ? {} : { coverage: member.config.coverage }),
          }
        : { ...known, priority: [...known.priority, ...priority] },
    )
  }
  return [...byKey.values()]
}
