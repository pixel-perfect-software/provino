// Opt-in `pool: 'threads'` (Track 9 §Pool 1): about 35 MiB less per worker, a clean OOM through
// `resourceLimits`, and no isolation from a native fault, which ends the whole process.
import { Worker } from 'node:worker_threads'
import { workerLink } from '@provino/rpc'
import type {
  CoordinatorToWorker,
  TransportFactory,
  WorkerExit,
  WorkerToCoordinator,
} from '@provino/types'
import {
  createTransport,
  forwardStdio,
  oomExit,
  printError,
  type TransportOptions,
} from './shared.ts'

/**
 * Options for `threadsTransport`.
 * @public
 */
export interface ThreadsTransportOptions extends TransportOptions {
  /**
   * Node flags for the thread. Default: inherited from this thread. A thread refuses V8 and
   * process-wide flags; those this process runs with are dropped (they apply to every thread
   * already), and any other the thread refuses fails its start.
   */
  readonly execArgv?: readonly string[]
  /** The thread's `process.env`, a copy. Default: a copy of this process's. */
  readonly env?: NodeJS.ProcessEnv
  /** Variables added over `env`, which is read when each thread spawns (after a global setup). */
  readonly workerEnv?: Readonly<Record<string, string>>
  /**
   * The thread's old-generation heap limit; going over it ends the thread with `oom` and this
   * limit. Without one the thread runs under Node's default, and an OOM is `oom` all the same.
   */
  readonly memoryLimitMb?: number
}

/**
 * How a thread that ended with `code` ended. A thread that went over its heap limit has `oom` and
 * the limit it ran under: the one the transport set, else the one Node gave it (`limitMb`), else
 * V8's default for this process, as a fork has.
 */
export function threadExit(
  code: number,
  outOfMemory: boolean,
  limitMb: number | undefined,
): WorkerExit {
  return outOfMemory ? oomExit(limitMb) : { type: 'exit', code }
}

/** Node's text for `ERR_WORKER_INVALID_EXEC_ARGV` (`lib/internal/errors.js`), before the flags. */
const REFUSED_PREFIX = 'Initiated Worker with invalid execArgv flags: '

/**
 * The flags a `new Worker` refused, read from Node's `ERR_WORKER_INVALID_EXEC_ARGV`, whose message
 * is the one place Node names them (it joins them with `, `); `undefined` for any other error.
 */
export function refusedFlags(error: unknown): readonly string[] | undefined {
  if (!(error instanceof Error)) return undefined
  if ((error as { code?: unknown }).code !== 'ERR_WORKER_INVALID_EXEC_ARGV') return undefined
  if (!error.message.startsWith(REFUSED_PREFIX)) return undefined
  return error.message.slice(REFUSED_PREFIX.length).split(', ')
}

/**
 * `execArgv` without the flags a thread refused, when the coordinator runs with every one of them
 * (`own`, its `process.execArgv`): a V8 or process-wide flag already applies to every thread of the
 * process, and an explicit list only repeats it. A refused flag written without `=` takes the next
 * token with it when that token is no flag (`--title provino`): Node names only the flag, and a
 * dashless token left behind ends its parse, so the thread would lose every flag after it.
 * `undefined` when any refused flag is not the coordinator's own (a config's flag a thread can't
 * take is the caller's error), or none was.
 */
export function ownFlagsDropped(
  execArgv: readonly string[],
  refused: readonly string[],
  own: readonly string[],
): readonly string[] | undefined {
  if (refused.length === 0 || !refused.every((flag) => own.includes(flag))) return undefined
  const kept: string[] = []
  for (let i = 0; i < execArgv.length; i++) {
    const token = execArgv[i] as string
    if (!refused.includes(token)) {
      kept.push(token)
      continue
    }
    const next = execArgv[i + 1]
    if (!token.includes('=') && next !== undefined && !next.startsWith('-')) i++
  }
  return kept
}

/**
 * Starts each worker in a worker thread.
 * @public
 */
export function threadsTransport(options: ThreadsTransportOptions): TransportFactory {
  const bootstrap = new URL(import.meta.resolve('@provino/orchestrator/worker/bootstrap'))
  const limitMb = options.memoryLimitMb
  // An explicit `execArgv` is parsed by Node's per-isolate options parser, which refuses a V8 or
  // process-wide flag (`src/node_worker.cc`), the coordinator's own too (`--max-old-space-size`,
  // `--no-wasm-code-gc`). Node says which; those the coordinator runs with are dropped once, for
  // this factory's every thread, since they apply to the whole process already.
  let execArgv = options.execArgv
  const start = (entry: string): Worker => {
    // Each start gets channels of its own: a port moves with the worker it is sent to.
    const channels = options.transformServices?.()?.channels()
    return new Worker(bootstrap, {
      workerData: { entry, ...(channels === undefined ? {} : { transformChannels: channels }) },
      ...(channels === undefined
        ? {}
        : { transferList: channels.services.map((service) => service.port) }),
      stdout: true,
      stderr: true,
      env:
        options.workerEnv === undefined
          ? (options.env ?? process.env)
          : { ...(options.env ?? process.env), ...options.workerEnv },
      ...(execArgv === undefined ? {} : { execArgv: [...execArgv] }),
      ...(limitMb === undefined ? {} : { resourceLimits: { maxOldGenerationSizeMb: limitMb } }),
    })
  }
  return createTransport('threads', options, (entry) => {
    let worker: Worker
    try {
      worker = start(entry)
    } catch (error) {
      const refused = refusedFlags(error)
      const kept =
        execArgv === undefined || refused === undefined
          ? undefined
          : ownFlagsDropped(execArgv, refused, process.execArgv)
      if (kept === undefined) throw error
      execArgv = kept
      worker = start(entry)
    }
    const stderr = forwardStdio(worker, options)
    let outOfMemory = false
    // Node fills in the limits a thread runs under once it is online, and empties them when it
    // stops, so an OOM with no configured limit reads its limit here, early.
    let runningLimitMb = limitMb
    worker.once('online', () => {
      const actual = worker.resourceLimits?.maxOldGenerationSizeMb
      if (limitMb === undefined && actual !== undefined && actual > 0) runningLimitMb = actual
    })
    // An uncaught error ends the thread with code 1, which the exit reports. Node prints it
    // nowhere, so it goes to the stderr sink, as a fork's would; only the OOM code changes what
    // the exit means.
    worker.on('error', (error: unknown) => {
      if ((error as { code?: unknown }).code === 'ERR_WORKER_OUT_OF_MEMORY') outOfMemory = true
      else printError(stderr, error)
    })
    return {
      link: workerLink<CoordinatorToWorker, WorkerToCoordinator>(worker),
      pid: undefined,
      onExit(listener) {
        worker.once('exit', (code) => {
          listener(threadExit(code, outOfMemory, runningLimitMb))
        })
      },
      kill() {
        void worker.terminate()
      },
    }
  })
}
