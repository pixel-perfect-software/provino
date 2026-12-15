// The default transport (Track 9 §Pool 1): a child process per worker, with advanced
// serialization so `Map`, `Set`, `BigInt`, `Date` and typed arrays cross, and piped stdio so a
// crash's last words reach the coordinator. A native fault stays in the child.
import { fork } from 'node:child_process'
import type { Duplex } from 'node:stream'
import { clearTimeout, setTimeout } from 'node:timers'
import { fileURLToPath } from 'node:url'
import { childProcessLink } from '@provino/rpc'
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
import { createStderrWatch, type StderrWatch } from './stderr-watch.ts'

/** How long after a child's exit its IPC channel and stdio may take to close. */
const DISCONNECT_GRACE_MS = 1000

/**
 * The variable that names, comma separated, the `startupEnv` variables a child must remove from its
 * own environment. `worker/bootstrap.ts` reads the same name (the two nodes can't share it; the end
 * to end test in `test/startup-env.test.ts` fails if they disagree).
 */
const STARTUP_ENV_NAMES = 'PROVINO_WORKER_STARTUP_ENV'

/**
 * Options for `forksTransport`.
 * @public
 */
export interface ForksTransportOptions extends TransportOptions {
  /** Node flags for the child. Default: this process's `execArgv`. */
  readonly execArgv?: readonly string[]
  /** The child's environment. Default: this process's. */
  readonly env?: NodeJS.ProcessEnv
  /**
   * Variables added over `env` (default: this process's, read when each child spawns, so what a
   * global setup set since is in it).
   */
  readonly workerEnv?: Readonly<Record<string, string>>
  /**
   * Variables for Node's own startup in the child (`NODE_COMPILE_CACHE`, which Node reads before
   * any of our code runs) that no test may see, since Jest sets none: they are added to the
   * child's environment, and the worker's bootstrap removes them from its `process.env` before it
   * loads anything (Node has acted on them by then). A variable the caller wants the tests to see
   * belongs in `env`. Forks only: a thread shares this process's environment and has no startup of
   * its own.
   */
  readonly startupEnv?: Readonly<Record<string, string>>
  /**
   * The child's old-generation heap limit, as `--max-old-space-size` (added after `execArgv`'s
   * flags, so it wins over one they have). A child that goes over it ends with `oom` and this
   * limit. Default: the flags' own, else V8's.
   */
  readonly memoryLimitMb?: number
}

/** The last `--max-old-space-size` among `execArgv` (as V8 reads them), in MB. */
function flaggedHeapLimitMb(execArgv: readonly string[]): number | undefined {
  for (const flag of execArgv.toReversed()) {
    const match = /^--max[-_]old[-_]space[-_]size=(\d+)$/.exec(flag)
    if (match !== null) return Number(match[1])
  }
  return undefined
}

/**
 * How a child that was killed by `signal` ended. V8 aborts (SIGABRT) a process that is out of heap
 * after printing a fatal error, and so does a `process.abort()`; its stderr says which (`sawHeapOom`:
 * the fatal error went by, wherever in the stream). A SIGABRT without that line is `likelyOom`,
 * as before.
 */
function signalExit(
  signal: NodeJS.Signals,
  sawHeapOom: boolean,
  limitMb: number | undefined,
): WorkerExit {
  if (signal === 'SIGABRT' && sawHeapOom) return oomExit(limitMb)
  return { type: 'signal', signal, likelyOom: signal === 'SIGABRT' }
}

/**
 * What `reportChildExit` reads of a child process (a `ChildProcess` is one).
 * @internal
 */
export interface ChildEvents {
  readonly pid?: number | undefined
  once(event: 'close', listener: () => void): unknown
  once(
    event: 'exit',
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
}

/**
 * Reports how a child ended, once. It has ended when it has exited *and* its IPC channel has
 * disconnected, so every message it sent first has arrived. Only a SIGABRT also waits for its stdio
 * to close: that is the one exit read from the last of its stderr (V8's out-of-memory line), and
 * any other must not wait for a test's grandchild that holds the pipe open. A grandchild holding
 * the channel or a pipe open could delay that forever, so after the exit it gets `graceMs`, then
 * is ignored.
 * @internal
 */
export function reportChildExit(
  watched: {
    readonly child: ChildEvents
    readonly link: { onExit(listener: () => void): unknown }
    readonly watch: Pick<StderrWatch, 'sawHeapOom'>
    /** The heap limit the child runs under, or `undefined` for V8's default. */
    readonly limitMb: number | undefined
    /** Where a spawn failure is printed. */
    readonly stderr: NodeJS.WritableStream
    readonly graceMs: number
  },
  listener: (exit: WorkerExit) => void,
): void {
  const { child, link, watch, limitMb, stderr, graceMs } = watched
  let ended: { readonly code: number | null; readonly signal: NodeJS.Signals | null } | undefined
  let disconnected = false
  let stdioClosed = false
  let reported = false
  let grace: NodeJS.Timeout | undefined
  const report = (): void => {
    if (reported || ended === undefined || !disconnected) return
    if (!stdioClosed && ended.signal === 'SIGABRT') return
    reported = true
    clearTimeout(grace)
    listener(
      ended.signal === null
        ? { type: 'exit', code: ended.code ?? 0 }
        : signalExit(ended.signal, watch.sawHeapOom, limitMb),
    )
  }
  link.onExit(() => {
    disconnected = true
    report()
  })
  child.once('close', () => {
    stdioClosed = true
    report()
  })
  // A spawn failure has no `exit` event; any later `error` (a send on a closing channel)
  // is reported by the exit that follows it.
  child.on('error', (error) => {
    if (child.pid !== undefined) return
    printError(stderr, error)
    ended = { code: 1, signal: null }
    disconnected = true
    stdioClosed = true
    report()
  })
  child.once('exit', (code, signal) => {
    ended = { code, signal }
    grace = setTimeout(() => {
      disconnected = true
      stdioClosed = true
      report()
    }, graceMs).unref()
    report()
  })
}

/**
 * Starts each worker in a forked child process.
 * @public
 */
export function forksTransport(options: ForksTransportOptions): TransportFactory {
  const bootstrap = fileURLToPath(import.meta.resolve('@provino/orchestrator/worker/bootstrap'))
  const flags = options.execArgv ?? process.execArgv
  const execArgv =
    options.memoryLimitMb === undefined
      ? [...flags]
      : [...flags, `--max-old-space-size=${options.memoryLimitMb}`]
  const limitMb = options.memoryLimitMb ?? flaggedHeapLimitMb(flags)
  const startupNames = Object.keys(options.startupEnv ?? {})
  return createTransport('forks', options, (entry) => {
    // With transform services a fork gets a fifth stdio pipe (fd 4), which carries its requests.
    const services = options.transformServices?.()
    const piped = services !== undefined && services.size > 0
    const child = fork(
      bootstrap,
      piped
        ? [
            entry,
            JSON.stringify({
              fd: 4,
              ...(services.hostedDir === undefined ? {} : { hostedDir: services.hostedDir }),
            }),
          ]
        : [entry],
      {
        serialization: 'advanced',
        stdio: piped
          ? ['ignore', 'pipe', 'pipe', 'ipc', 'pipe']
          : ['ignore', 'pipe', 'pipe', 'ipc'],
        execArgv,
        env:
          startupNames.length === 0 && options.workerEnv === undefined
            ? (options.env ?? process.env)
            : {
                ...(options.env ?? process.env),
                ...options.workerEnv,
                ...options.startupEnv,
                ...(startupNames.length === 0
                  ? {}
                  : { [STARTUP_ENV_NAMES]: startupNames.join(',') }),
              },
      },
    )
    const pipe = child.stdio[4]
    if (piped && pipe !== null && pipe !== undefined) {
      const stop = services.routePipe(pipe as Duplex)
      child.once('exit', stop)
    }
    const stderr = forwardStdio(child, options)
    const watch = createStderrWatch()
    child.stderr?.on('data', (chunk: Buffer) => {
      watch.push(chunk.toString())
    })
    const link = childProcessLink<CoordinatorToWorker, WorkerToCoordinator>(child)
    return {
      link,
      pid: child.pid,
      onExit(listener) {
        reportChildExit(
          { child, link, watch, limitMb, stderr, graceMs: DISCONNECT_GRACE_MS },
          listener,
        )
      },
      kill(signal) {
        child.kill(signal)
      },
    }
  })
}
