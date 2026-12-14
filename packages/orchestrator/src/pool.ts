// T9.5 (Track 9 §Pool): lazy spawn up to `maxWorkers`, warm reuse by `WorkerKey`, one file in
// flight per worker, a crash charged to the one file that was running, and a worker replaced
// after a file that leaked globals (D22), after `maxFilesPerWorker` files, or once it holds more
// than `memoryLimitBytes`. A file still running after `fileTimeoutMs` has its worker killed. A
// run that bails closes the pool; a second Ctrl+C is its `forceSignal`.
import { availableParallelism } from 'node:os'
import type { RpcHandlers } from '@provino/rpc'
import type {
  CoordinatorMethods,
  FileJob,
  PoolKind,
  PoolOptions,
  Transport,
  TransportFactory,
  WorkerEvent,
  WorkerExit,
  WorkerInit,
  WorkerKey,
  WorkerProject,
} from '@provino/types'
import { connectWorker, type FileDone, type WorkerConnection } from './connect.ts'
import { OrchestratorError } from './errors.ts'
import { isRunSignal } from './exit-code.ts'
import { sameWorkerKey, workerKeyId } from './key.ts'
import {
  type BusyWorker,
  initialWorkers,
  insertSorted,
  type KeyStartCostSamples,
  keyStartCost,
  keyStartCostSamples,
  medianSorted,
  msUntilOutgrown,
  outgrown,
  type ResolvedStartCost,
  shouldStartAnother,
} from './sizing.ts'
import { describeExit } from './transport/shared.ts'

/** After this many workers in a row fail to start, the pool starts no more (Track 9). */
const MAX_START_FAILURES = 3

/**
 * How long after a worker dies of SIGINT, SIGTERM or SIGHUP the run may still hear that signal
 * itself. A task runner cancels with one signal to the whole process group, so the workers die of
 * it as the coordinator receives it, and the exit can be seen first. A worker lost to such a signal
 * with no cancellation within this window was killed by something else.
 */
const GROUP_SIGNAL_WINDOW_MS = 500

/** Whether a worker ended of a signal that ends a run, which a group signal is. */
function diedOfRunSignal(exit: WorkerExit): boolean {
  return exit.type === 'signal' && isRunSignal(exit.signal)
}

/**
 * The default `maxWorkers`: every core but one, and at least one (Track 9 §Pool 4).
 * @public
 */
export function defaultMaxWorkers(): number {
  return Math.max(1, availableParallelism() - 1)
}

/**
 * What an error the pool reports is: a worker lost while it ran no file, or anything else.
 * @public
 */
export type PoolErrorKind = 'worker-lost' | 'other'

/**
 * How a pool sizes its worker count to the run's predicted work, with `maxWorkers` as the cap. A
 * waiting file always gets a worker: a key with none alive or starting starts one.
 *
 * Per worker key, the pool starts workers up to the key's planned count (`planned`), or, with no
 * plan, two (the ramp), then one more only when a file of the key waits and no worker of it is
 * idle or starting, and either the waiting work per live worker is over the key's start cost (the
 * ramp: the waiting files times the median time of the files that were not a worker's first, or,
 * before one has ended, the longest such a file of the key has been running; a first file carries
 * the worker's cold start, which its start cost holds), or the key's workers have outgrown their count: every one
 * has been on its file longer than the start cost, or one file has run past its `expectedMs` by
 * more than it. The pool checks that again when it would first hold, so long files can't stall it.
 * The start cost is the one measured in this pool, else `startCost`'s, else spawn to ready alone.
 * @public
 */
export interface PoolSizing {
  /**
   * The workers to start for the key whose `workerKeyId` is `keyId` before it grows, planned from
   * the run's history; `undefined`: the key ramps. Asked whenever the pool decides, so a run may
   * answer once its files are known. Capped by `maxWorkers`, which every key shares, and never
   * below 1.
   */
  readonly planned?: (keyId: string) => number | undefined
  /** What starting a worker of the key `keyId` cost on this machine before, in ms; `undefined`: unknown. */
  readonly startCost?: (keyId: string) => number | undefined
  /**
   * Receives what starting a worker cost, in ms, once per worker: from its spawn to its ready, plus
   * how far its first file ran over the median time of the key's files that were not a worker's
   * first (its cold start). Reported once its first file is done and a file of the key past a
   * worker's first has ended; a sample still held when the key has nothing left to run (after
   * `drain`) or at `close` is worked out with the first file's `FileRequest.expectedMs` in that
   * median's place, or with the whole first file when it has none. `request` is that first file.
   * It must not throw; if it does, the error goes to `PoolDeps.onError`.
   */
  readonly onStartCost?: (ms: number, request: FileRequest) => void
  /**
   * The clock the pool sizes with, in ms: `performance.now` by default; a test's simulated clock.
   * @internal
   */
  readonly now?: () => number
  /**
   * The timers its re-checks are set with: unref'd `setTimeout` by default; a test's simulated ones.
   * @internal
   */
  readonly timers?: {
    readonly set: (callback: () => void, ms: number) => unknown
    readonly clear: (handle: unknown) => void
  }
}

/**
 * What a pool needs from the run that owns it.
 * @public
 */
export interface PoolDeps {
  /** Makes the transport factory for `PoolOptions.kind`. Called once. */
  readonly transport: (kind: PoolKind) => TransportFactory
  /**
   * The init a new worker of `key` is started with. `project` is the project of the file it is
   * started for (`FileJob.project`), when the job names one: the project the worker boots as it
   * starts.
   */
  readonly init: (key: WorkerKey, workerId: number, project?: string) => WorkerInit
  /**
   * The project a worker is sent with its first file of that project (`FileJob.project`), when it
   * serves several (a key at the `realm` tier names none): asked once per worker and project, and
   * ready to cross to a worker. A throw fails that file as a `start-failed` outcome and keeps the
   * worker. Without it, a worker is never sent one.
   */
  readonly project?: (identity: string) => WorkerProject
  /** The coordinator methods every worker may call. */
  readonly methods: RpcHandlers<CoordinatorMethods>
  /**
   * Receives the events of a worker that is running no file: what it sends while it stops (the
   * teardown of a worker-scoped environment). Without it they are dropped.
   */
  readonly onIdleEvents?: (workerId: number, events: readonly WorkerEvent[]) => void | Promise<void>
  /**
   * Receives a failure of `onIdleEvents`, or of a `FileRequest.onEvents` that fails after its file
   * is over, and a worker that ended badly while it ran no file (`kind` `'worker-lost'`, the error
   * `ORCH_WORKER_EXITED`; anything else is `'other'`), with the id of the worker it came from when
   * one did. Without it the error is thrown, uncaught.
   */
  readonly onError?: (error: unknown, kind: PoolErrorKind, workerId?: number) => void
  /**
   * Receives what is worth saying but fails nothing: a worker that answered its stop (every file it
   * took had reported) but whose process did not exit within the teardown timeout, and was killed.
   * Without it the warning is dropped.
   */
  readonly onWarning?: (message: string) => void
  /**
   * Whether the workers' processes write data as they exit (an outside collector's
   * `NODE_V8_COVERAGE` profile, which Node writes during `process.exit`). Then a kill after the
   * deadline can lose or truncate it, so a hung exit stays an error. Default: no.
   */
  readonly exitWritesData?: () => boolean
  /**
   * Sizes the worker count to the work (`PoolSizing`). Without it, a worker is started for every
   * waiting file while fewer than `maxWorkers` are alive. A transport that shares the process
   * (inline) ignores it: it runs one worker, and measures nothing.
   */
  readonly sizing?: PoolSizing
  /** Aborting it behaves like `close`, and files that were running or waiting are `aborted`. */
  readonly signal?: AbortSignal
  /**
   * Aborting it kills every worker that is still alive at once (SIGKILL), the ones in the middle
   * of a graceful stop included, so `close` returns without waiting out the teardown timeout. It
   * also aborts the pool, as `signal` does: a second Ctrl+C is this.
   *
   * An inline worker is this process, so a kill can only close its link: a file that is awaiting
   * something is given up on (its `run` is `aborted`, and `close` does not wait for the worker to
   * wind down), but code that is looping synchronously in-process cannot be interrupted at all.
   */
  readonly forceSignal?: AbortSignal
}

/**
 * One file for the pool to run.
 * @public
 */
export interface FileRequest {
  /** What the worker must match to take the file. */
  readonly key: WorkerKey
  readonly job: FileJob
  /**
   * How long the file is predicted to take, in ms (its usable history, else the timings file): what
   * the pool's growth compares its running time with, and what a worker's first file is measured
   * against when no other file of its key ends (`PoolSizing.onStartCost`). Omitted: none.
   */
  readonly expectedMs?: number
  /** Called once a worker has taken the file, before the job is sent to it. */
  readonly onStart?: (workerId: number) => void | Promise<void>
  /** Receives each pack of the file's events, in order; the worker waits for it to settle. */
  readonly onEvents: (events: readonly WorkerEvent[]) => void | Promise<void>
  /**
   * Called when the worker has finished the file, with every one of its events handled, and
   * before the pool gives that worker (or its replacement) the next file: a decision that must
   * come before the next file starts (`--bail`) is made here. It must not throw; if it does, the
   * error goes to `PoolDeps.onError` and the file is `done` all the same.
   */
  readonly onDone?: (done: FileDone) => void
  /**
   * The changed paths the worker that took the file has not been told about (a watch session's
   * stale modules), asked for just before the job is sent: they go as `FileJob.staleModules`, and
   * the worker drops its records of them before the file starts. Omitted, or an empty list: none.
   */
  readonly staleModules?: (workerId: number) => readonly string[]
}

/**
 * How a file ended in the pool.
 * - `done`: the worker finished the file (it may have failed; its events say).
 * - `crashed`: the worker exited while it ran the file; a replacement serves the next one.
 * - `failed`: the file's `onEvents` threw, so the worker's state is unknown and it was replaced.
 * - `start-failed`: no worker could be started for the file (`error` is why, `exit` how the worker
 *   ended when that was the cause, `workerId` the worker whose start failed). After three failures in a row the pool starts no more workers; the files
 *   still waiting wait for any worker that is alive or still starting, and once none is, each gets
 *   the last failure's `error` and `workerId` (no worker took those files, so the id is the one
 *   their error belongs to).
 * - `aborted`: the pool was aborted or closed before the file finished.
 * @public
 */
export type PoolOutcome =
  | {
      readonly type: 'done'
      readonly workerId: number
      readonly done: FileDone
      /** Set when the file was its worker's first: its time holds the worker's cold start. */
      readonly first?: true
    }
  | { readonly type: 'crashed'; readonly workerId: number; readonly exit: WorkerExit }
  | { readonly type: 'failed'; readonly workerId: number; readonly error: unknown }
  | {
      readonly type: 'start-failed'
      readonly workerId: number
      readonly error: unknown
      readonly exit?: WorkerExit
    }
  | { readonly type: 'aborted' }

/**
 * A pool of workers. Requests are served in the order they were made.
 * @public
 */
export interface Pool {
  /** Resolves when the file has ended; never rejects. */
  run(request: FileRequest): Promise<PoolOutcome>
  /**
   * Says no more files will be requested (until then a worker that goes idle is kept for the next
   * one): from now on a worker that is idle with no file waiting is stopped at once, so shutdown
   * overlaps the files still running. `close` is still what waits for every worker. A `run` made
   * afterwards still works; its worker is stopped after the file.
   */
  drain(): void
  /**
   * Gives up the files still waiting for a worker, or for one that is starting, and any whose
   * `onStart` is still running (they resolve `aborted` and are never sent; a worker started for one
   * is kept), and leaves the ones already running alone: no file starts from now on. A run that bails by test count uses it,
   * with `cancelRunning`.
   */
  cancelQueued(): void
  /**
   * Sends `cancel` to every worker running a file (T5.12): each running file stops its running
   * test, skips the tests left as `cancelled`, and ends with its `fileDone` as usual, so its
   * outcome is `done` and its worker is kept. A test-level `bail` uses it after `cancelQueued`.
   */
  cancelRunning(reason: Parameters<WorkerConnection['cancel']>[0]): void
  /**
   * Aborts what is waiting or running (a running file's worker is killed at once), stops every
   * worker (`stop`, the teardown timeout, SIGTERM, SIGKILL) and resolves once all have exited.
   * Calling it again returns the same promise.
   */
  close(): Promise<void>
  /**
   * Ends what has been asked for so far and leaves the pool open (a watch session's interrupt): the
   * files still waiting, or waiting for a worker that is starting, resolve `aborted`, and a running
   * file's worker is killed at once (its file resolves `aborted`). Idle workers, and a worker that
   * finishes starting, are kept for the next file. `keepRunning` leaves the running files alone
   * (`cancelQueued` without its lasting effect: a file asked for afterwards still runs).
   */
  interrupt(options?: { readonly keepRunning?: boolean }): void
  /**
   * Replaces the workers whose key, or the projects they serve, `which` picks (a watch session's
   * added or removed file, whose resolution or shared instances a worker may hold, or a project whose
   * provided values changed): an idle one is stopped now, a busy one once its file ends, and one
   * still starting after its first file (or at once, when its file was given up). `projects` holds
   * the identities of the projects the worker booted, or was sent (one still starting: the one it
   * starts with). Resolves once every worker it picked is gone, a worker that finishes starting
   * afterwards included; never rejects.
   */
  retire(which: (key: WorkerKey, projects: ReadonlySet<string>) => boolean): Promise<void>
  /**
   * Forgets the failed starts of every key that has no worker starting now, so a pool kept across
   * runs (a watch session) tries a key whose three starts failed again in the next run, rather than
   * failing its files at once until it is closed.
   */
  resetFailures(): void
}

type EventHandler = (events: readonly WorkerEvent[]) => void | Promise<void>

/** One worker, as the pool tracks it. */
interface Slot {
  readonly id: number
  readonly key: WorkerKey
  readonly transport: Transport
  readonly connection: WorkerConnection
  /** Settles once the worker is gone: it has exited, or, for one that shares the process, the force signal has come. */
  readonly gone: Promise<unknown>
  /** Where the worker's events go: the running file's handler, or none between files. */
  readonly route: { handler: EventHandler | undefined }
  /** Whether it is running a file. */
  state: 'idle' | 'busy'
  /** Set once the worker is being stopped, or waited for after a kill; settles when it is gone. */
  stopped: Promise<unknown> | undefined
  /** How the worker ended, once the transport reports it (it is gone from then on). */
  exit: WorkerExit | undefined
  /** Whether it was running a file when it ended: that file takes the blame, not the run. */
  diedBusy: boolean
  /**
   * Why the pool killed it (`kill`): an abort, or a file past `fileTimeoutMs`. Set, the worker is
   * dying: it takes no more files and its exit is no news.
   */
  killedFor: 'abort' | 'deadline' | undefined
  /** How many files it has run, for `maxFilesPerWorker`. */
  files: number
  /** `retire` picked it while it ran a file (or started): it is stopped once that file ends. */
  retireAfter: boolean
  /** The projects it booted as it started or was sent with a file, by identity. */
  readonly projects: Set<string>
  /**
   * Spawn to ready in ms, kept until its first file is done and its start cost is reported; none
   * once reported, or when the pool sizes nothing.
   */
  readyMs: number | undefined
  /** When it was sent its current file (the sizing clock); none while idle, or when the pool sizes nothing. */
  busySince: number | undefined
  /** Its current file's `FileRequest.expectedMs`. */
  expectedMs: number | undefined
}

interface Waiter {
  readonly request: FileRequest
  /** `workerKeyId(request.key)`, taken once: the pool counts and decides per key. */
  readonly keyId: string
  readonly resolve: (outcome: PoolOutcome) => void
}

/**
 * The project a worker started for `request`'s file boots as it starts, and serves while it starts,
 * by identity: the file's (`FileJob.project`), else its key's; none for neither.
 */
function startingProjects(request: FileRequest): string[] {
  const identity = request.job.project ?? request.key.project
  return identity === undefined ? [] : [identity]
}

/** A worker that is alive and neither being stopped nor killed: one that may take a file. */
function usable(slot: Slot): boolean {
  return slot.exit === undefined && slot.stopped === undefined && slot.killedFor === undefined
}

/** The limits of `options`, each checked: a number that makes no sense is `ORCH_BAD_OPTION`. */
function checkedLimits(options: PoolOptions): {
  readonly maxFilesPerWorker: number | undefined
  readonly memoryLimitBytes: number | undefined
  readonly fileTimeoutMs: number | undefined
} {
  const { maxFilesPerWorker, memoryLimitBytes } = options.recycle
  const { fileTimeoutMs } = options
  if (
    maxFilesPerWorker !== undefined &&
    !(Number.isSafeInteger(maxFilesPerWorker) && maxFilesPerWorker >= 1)
  ) {
    throw new OrchestratorError(
      'ORCH_BAD_OPTION',
      `recycle.maxFilesPerWorker (the files a worker runs before it is replaced) must be a whole number of at least 1 (got ${String(maxFilesPerWorker)})`,
    )
  }
  if (memoryLimitBytes !== undefined && !(memoryLimitBytes >= 0)) {
    throw new OrchestratorError(
      'ORCH_BAD_OPTION',
      `recycle.memoryLimitBytes (what a worker may hold before it is replaced) must be a number of bytes, 0 or more (got ${String(memoryLimitBytes)})`,
    )
  }
  if (fileTimeoutMs !== undefined && !(fileTimeoutMs > 0 && Number.isFinite(fileTimeoutMs))) {
    throw new OrchestratorError(
      'ORCH_BAD_OPTION',
      `fileTimeoutMs (the longest one file may run) must be a number of milliseconds above 0 (got ${String(fileTimeoutMs)})`,
    )
  }
  return { maxFilesPerWorker, memoryLimitBytes, fileTimeoutMs }
}

/** A worker that failed to start; the pool stops starting after `MAX_START_FAILURES` in a row. */
interface StartFailure {
  /** How many starts have failed in a row, this one included. */
  readonly count: number
  readonly workerId: number
  readonly error: unknown
}

/** The `start-failed` outcome for `failure`. */
function startFailed(failure: Pick<StartFailure, 'workerId' | 'error'>): PoolOutcome {
  const { workerId, error } = failure
  const exit = workerExitOf(error)
  return { type: 'start-failed', workerId, error, ...(exit === undefined ? {} : { exit }) }
}

/**
 * The `WorkerExit` inside an error that says a worker exited before or while it worked: a file
 * rejected by `ORCH_WORKER_EXITED`, or a start that ended in `ORCH_WORKER_EXITED` or
 * `ORCH_WORKER_START_TIMEOUT`. `undefined` for any other error.
 */
export function workerExitOf(error: unknown): WorkerExit | undefined {
  if (!(error instanceof OrchestratorError)) return undefined
  if (error.code !== 'ORCH_WORKER_EXITED' && error.code !== 'ORCH_WORKER_START_TIMEOUT') {
    return undefined
  }
  return error.exit
}

/**
 * Creates a pool. A worker is started only when a file is waiting and fewer than `maxWorkers`
 * are alive (a worker that is stopping still counts until it has exited). A waiting file takes an
 * idle worker with an equal `WorkerKey`; if none is idle and the limit is reached, an idle worker
 * with another key is stopped to make room. Each worker runs one file at a time, so a crash
 * costs only that file.
 *
 * After a file whose `fileDone.leakedGlobals` is not empty, the worker is stopped rather than
 * reused (`recycle.onLeak`, default on; D22): the next file would see what the first left behind.
 *
 * Three workers in a row that fail to start end the starting (a worker that starts resets the
 * count). The pool then gives up only when no worker is alive or still starting: until then, the
 * files left wait for the workers that are, and the pool never fails a file a healthy worker could
 * run.
 *
 * A worker is also replaced after `recycle.maxFilesPerWorker` files, and after a file whose
 * `fileDone.memoryBytes` is over `recycle.memoryLimitBytes` (`0` replaces it after every file;
 * never for a worker of a transport with `sharesProcess`, whose memory is the coordinator's). The
 * pool starts each of those workers with that limit (`WorkerInit.memoryLimitBytes`), so one over
 * it collects garbage once and reports the heap it still holds. Both are decided once the file's outcome is known, so the worker is stopped in the background
 * and the next file goes to another one.
 *
 * With `deps.sizing`, fewer than `maxWorkers` may start: a planned count per worker key, else a
 * ramp from two, and either grows while the waiting work outweighs what starting a worker costs or
 * the busy workers have outgrown their count (`PoolSizing`).
 *
 * A file still running `fileTimeoutMs` after it was sent has its worker killed; its outcome is
 * `crashed` with `{ type: 'timeout', phase: 'file', limitMs }`. A bad `recycle` or `fileTimeoutMs` throws
 * `ORCH_BAD_OPTION`.
 * @public
 */
export function createPool(options: PoolOptions, deps: PoolDeps): Pool {
  const { recycle } = options
  const { maxFilesPerWorker, memoryLimitBytes, fileTimeoutMs } = checkedLimits(options)
  const fileTimeout =
    fileTimeoutMs === undefined ? undefined : ({ phase: 'file', limitMs: fileTimeoutMs } as const)
  const recycleOnLeak = recycle.onLeak !== false
  const factory = deps.transport(options.kind)
  // A worker in this process: a kill can't end it (a cancel gives up a test's body, never a hook or
  // a synchronous loop), and its memory is the coordinator's.
  const sharesProcess = factory.sharesProcess === true
  /**
   * The memory limit this pool enforces: none for a worker that shares the process, whose memory
   * is the coordinator's and which no replacement frees. `worn` compares with it and `initOf`
   * sends it, so the worker collects exactly when the pool would replace.
   */
  const recycleLimit = sharesProcess ? undefined : memoryLimitBytes
  const maxWorkers = Math.min(
    Math.max(1, Math.floor(options.maxWorkers) || 1),
    factory.maxWorkers ?? Number.POSITIVE_INFINITY,
  )
  // D301: the one place sizing is turned off for a transport that shares the process. Its worker
  // is the only one there can be (an inline factory caps `maxWorkers` at 1), and its start costs
  // nothing, so there is nothing to size or measure.
  const sizing = sharesProcess ? undefined : deps.sizing
  const now = sizing?.now ?? ((): number => performance.now())
  const timers = sizing?.timers ?? {
    set: (callback: () => void, ms: number): unknown => setTimeout(callback, ms).unref(),
    clear: (handle: unknown): void => clearTimeout(handle as NodeJS.Timeout),
  }
  /**
   * Per worker key id, the start costs this pool measured (`KeyStartCosts`, each list sorted) and
   * their `keyStartCost`, worked out as a sample is added.
   */
  const startCosts = new Map<string, { whole: number[]; ready: number[] }>()
  /**
   * Per worker key id, its first files' start cost samples, each held until a file of the key past
   * a worker's first has ended (`keyStartCostSamples`).
   */
  const samples = new Map<string, KeyStartCostSamples<{ slotId: number; request: FileRequest }>>()
  /**
   * The time of every file this pool measured but a worker's first, sorted: the ramp's median file
   * time. A first file carries the worker's cold start, which its start cost already holds.
   */
  const fileTimes: number[] = []
  /** Per worker key id, the re-check `pump` set when it held the key (`recheckLater`). */
  const rechecks = new Map<string, unknown>()

  /**
   * What a worker is started with: the caller's init plus `recycleLimit`, so the worker collects
   * its garbage once before it reports a heap over it (`WorkerInit.memoryLimitBytes`), and
   * `sharesProcess` for a worker that runs in this process.
   */
  function initOf(
    key: WorkerKey,
    workerId: number,
    workerNumber: number,
    project: string | undefined,
  ): WorkerInit {
    return {
      ...deps.init(key, workerId, project),
      workerNumber,
      ...(sharesProcess
        ? { sharesProcess: true }
        : recycleLimit === undefined
          ? {}
          : { memoryLimitBytes: recycleLimit }),
    }
  }

  /** The numbers (from 1) the workers alive, starting or stopping hold (`WorkerInit.workerNumber`). */
  const numbersHeld = new Set<number>()
  function takeNumber(): number {
    let number = 1
    while (numbersHeld.has(number)) number++
    numbersHeld.add(number)
    return number
  }

  const slots = new Set<Slot>()
  const waiters: Waiter[] = []
  /** How many of `waiters` each worker key id has: an entry only while it is above 0. */
  const waitingByKey = new Map<string, number>()

  function addWaiter(waiter: Waiter): void {
    waiters.push(waiter)
    waitingByKey.set(waiter.keyId, (waitingByKey.get(waiter.keyId) ?? 0) + 1)
  }

  /** Takes the waiter at `at` out of `waiters`. */
  function takeWaiter(at: number): Waiter | undefined {
    const [waiter] = waiters.splice(at, 1)
    if (waiter === undefined) return undefined
    const left = (waitingByKey.get(waiter.keyId) ?? 1) - 1
    if (left > 0) waitingByKey.set(waiter.keyId, left)
    else waitingByKey.delete(waiter.keyId)
    return waiter
  }
  const spawns = new Set<Promise<void>>()
  /** Every stop under way, so `close` waits for workers that exited before it was called too. */
  const stops = new Set<Promise<unknown>>()
  /** The workers still starting, over every key. */
  let spawning = 0
  let nextWorkerId = 1
  /**
   * Per worker key: how many of its workers are still starting, and its latest failed start with
   * how many in a row (cleared by a start of that key that works). An entry exists only while
   * either is set.
   */
  const keyStates = new Map<string, { spawning: number; failure?: StartFailure | undefined }>()
  /** How many entries of `keyStates` hold a failure: `pump` scans the waiters only when some do. */
  let failedKeys = 0
  /** Settles when the force signal comes: what an in-process worker's wind-down is no longer waited for after. */
  const forced = Promise.withResolvers<'forced'>()
  let draining = false
  /** `cancelQueued` was called: a file asked for after it is not run. */
  let cancelled = false
  /** Aborted with the pool: kills the workers that have not said `ready` yet. */
  const controller = new AbortController()
  /** The files a worker is starting for, by that worker's id: `interrupt` gives them up, `retire` marks the worker. */
  const starting = new Map<number, Waiter>()
  /** Files given up by `interrupt` while their worker started: the worker is kept, the file not run. */
  const givenUp = new WeakSet<Waiter>()
  /** Workers `retire` picked while they started. */
  const retireOnStart = new Set<number>()
  /** Per worker that is starting: settles with its slot once it has started, or with none. */
  const startEnds = new Map<number, Promise<Slot | undefined>>()
  let closing: Promise<void> | undefined

  /**
   * The failure that ended the starting of `workerKey`'s workers, once `MAX_START_FAILURES` in a
   * row have happened. Another key's workers are unaffected: a project that cannot start must not
   * fail the files of one that can.
   */
  function exhausted(workerKey: WorkerKey): StartFailure | undefined {
    const failure = keyStates.get(workerKeyId(workerKey))?.failure
    return failure !== undefined && failure.count >= MAX_START_FAILURES ? failure : undefined
  }

  /** Reports an error no caller waits on: to `onError`, else thrown uncaught, as `connectWorker` does. */
  function report(error: unknown, kind: PoolErrorKind = 'other', workerId?: number): void {
    if (deps.onError !== undefined) deps.onError(error, kind, workerId)
    else
      queueMicrotask(() => {
        throw error
      })
  }

  /** Ends the worker, gracefully, and waits until it is gone. Never rejects. */
  async function stop(slot: Slot): Promise<void> {
    void (async (): Promise<void> => {
      try {
        await slot.transport.terminate(false)
      } catch (error) {
        // A transport that can't stop gracefully is killed; the failure is still reported.
        report(error, 'other', slot.id)
        await slot.transport
          .terminate(true)
          .catch((killError: unknown) => report(killError, 'other', slot.id))
      }
    })()
    await slot.gone
  }

  /** Notes that `slot` is being stopped, until `stopped` settles: it takes no more files, and `close` waits. */
  function track(slot: Slot, stopped: Promise<unknown>): void {
    slot.stopped = stopped
    stops.add(stopped)
    void stopped.finally(() => stops.delete(stopped))
  }

  /**
   * Stops an idle or finished worker, in the background. One that is being killed is not stopped
   * again, only waited for.
   */
  function retire(slot: Slot): void {
    if (slot.stopped !== undefined) return
    track(slot, slot.killedFor === undefined ? stop(slot) : slot.gone)
  }

  /**
   * Kills the worker, whatever it is doing. From now on it takes no file (so a file that finishes
   * in the same turn, its `fileDone` already on the way, keeps its own result and the next file is
   * not sent to a worker that is dying) and its exit is no news.
   */
  function kill(slot: Slot, cause: 'abort' | 'deadline'): void {
    slot.killedFor ??= cause
    // The transport reports a deadline kill as the exit, with the limit (`{ type: 'timeout' }`).
    void slot.transport.terminate(true, cause === 'deadline' ? fileTimeout : undefined)
  }

  /** The worker has exited: it takes up no place any more. */
  function forget(slot: Slot): void {
    slots.delete(slot)
    pump()
  }

  function settleWaiters(outcome: PoolOutcome): void {
    waitingByKey.clear()
    for (const waiter of waiters.splice(0)) waiter.resolve(outcome)
  }

  /** Kills every worker that is still alive, whatever it is doing, and aborts the pool. */
  function forceKill(): void {
    abort()
    for (const slot of slots) if (slot.exit === undefined) kill(slot, 'abort')
    forced.resolve('forced')
  }

  function abort(): void {
    if (controller.signal.aborted) return
    for (const handle of rechecks.values()) timers.clear(handle)
    rechecks.clear()
    settleWaiters({ type: 'aborted' })
    // A worker running a file is killed at once; its `run` then rejects, which is `aborted`.
    for (const slot of slots) if (slot.state === 'busy') kill(slot, 'abort')
    // A worker still starting is killed too, rather than waited for.
    controller.abort()
  }

  /**
   * Resolves `true` once the run's own signal (or the force signal) is aborted, `false` if that
   * does not happen within `GROUP_SIGNAL_WINDOW_MS`: whether a worker that died of a signal died of
   * the run's cancellation.
   */
  function cancelledSoon(): Promise<boolean> {
    const signals = [deps.signal, deps.forceSignal].filter((signal) => signal !== undefined)
    if (signals.some((signal) => signal.aborted)) return Promise.resolve(true)
    if (signals.length === 0) return Promise.resolve(false)
    return new Promise((resolve) => {
      const either = AbortSignal.any(signals)
      const settle = (cancelled: boolean): void => {
        clearTimeout(timer)
        either.removeEventListener('abort', onAbort)
        resolve(cancelled)
      }
      const onAbort = (): void => settle(true)
      const timer = setTimeout(() => settle(false), GROUP_SIGNAL_WINDOW_MS)
      either.addEventListener('abort', onAbort, { once: true })
    })
  }

  /**
   * A worker that ended without being asked to, or ended badly while it was asked to stop, and
   * wasn't running a file (a running file takes the blame as `crashed`), is an error of the run,
   * unless it died of the signal that is cancelling the run (`GROUP_SIGNAL_WINDOW_MS`), or it
   * answered its stop and only its exit ran out the teardown timeout (`onWarning`).
   */
  function reportExit(slot: Slot): void {
    const { exit } = slot
    if (exit === undefined || slot.diedBusy || slot.killedFor !== undefined) return
    if (exit.type === 'exit' && exit.code === 0) return
    // It answered `stopped`, so its files were done: only its exit hung (an `exit` listener, a
    // native addon's teardown), and the transport ended it. Jest and Vitest warn here too. Provino's
    // own coverage and snapshot data go out in `runner.stop`, before `stopped`, so the kill
    // can't lose them; data a process writes at exit (an outside `NODE_V8_COVERAGE`) can be lost,
    // so with that set the hung exit stays an error.
    if (exit.type === 'timeout' && exit.phase === 'stop' && exit.stop?.stopped === true) {
      if (deps.exitWritesData?.() !== true) {
        deps.onWarning?.(
          `Worker ${slot.id} stopped, but did not exit in time (${describeExit(exit)}); data a process writes at exit may be incomplete`,
        )
        return
      }
    }
    // An unanswered stop keeps failing the run, though Jest and Vitest only warn there: Provino's
    // coverage and snapshot summaries arrive with the stop's answer, so a missing answer can mean
    // lost data.
    const lost = (): void =>
      report(
        new OrchestratorError(
          'ORCH_WORKER_EXITED',
          `Worker ${slot.id} exited while it ran no file (${describeExit(exit)})`,
          { exit },
        ),
        'worker-lost',
        slot.id,
      )
    if (!diedOfRunSignal(exit)) lost()
    else void cancelledSoon().then((cancelled) => cancelled || lost())
  }

  /** The workers of `workerKey` that are alive and not being stopped or killed: the key's live ones. */
  function* liveOf(workerKey: WorkerKey): Generator<Slot> {
    for (const slot of slots) if (usable(slot) && sameWorkerKey(slot.key, workerKey)) yield slot
  }

  /** How many workers of the key `keyId` are still starting. */
  function startingOf(keyId: string): number {
    return keyStates.get(keyId)?.spawning ?? 0
  }

  /** Whether a worker of `workerKey` is alive (and not being stopped) or still starting: one that may take its file. */
  function canServe(workerKey: WorkerKey): boolean {
    return startingOf(workerKeyId(workerKey)) > 0 || liveOf(workerKey).next().done !== true
  }

  /**
   * An idle worker that may take `request`'s file: one of its key that already booted the file's
   * project first, else any of its key (it is sent the project with the file). Files are never
   * reordered for it.
   */
  function idleFor(request: FileRequest): Slot | undefined {
    let other: Slot | undefined
    for (const slot of liveOf(request.key)) {
      if (slot.state !== 'idle') continue
      const project = request.job.project
      if (project === undefined || slot.projects.has(project)) return slot
      other ??= slot
    }
    return other
  }

  /**
   * The project to send with `request`'s file to `slot`: none when the worker has it, or the pool
   * sends none. It throws what `PoolDeps.project` throws.
   */
  function projectToSend(slot: Slot, request: FileRequest): WorkerProject | undefined {
    const identity = request.job.project
    if (identity === undefined || slot.projects.has(identity) || deps.project === undefined) {
      return undefined
    }
    return deps.project(identity)
  }

  /** Gives waiting files to idle workers, starts workers for the rest while there is room. */
  function pump(): void {
    if (controller.signal.aborted) return
    /** The keys `startsNow` said no to in this pass: their later files wait too. */
    let holding: Set<string> | undefined
    // Too many starts of a key failed in a row. Its files left fail only once no worker of that key
    // is left that could run them; while one is alive or starting, they wait for it. Other keys'
    // files are never touched.
    if (failedKeys > 0) {
      for (let at = 0; at < waiters.length; ) {
        const waiter = waiters[at] as Waiter
        const gaveUp = exhausted(waiter.request.key)
        if (gaveUp !== undefined && !canServe(waiter.request.key)) {
          takeWaiter(at)
          waiter.resolve(startFailed(gaveUp))
        } else at++
      }
    }
    for (let at = 0; at < waiters.length; ) {
      const waiter = waiters[at]
      if (waiter === undefined) break
      if (holding?.has(waiter.keyId) === true) {
        // Its key has no idle worker and starts none in this pass.
        at++
        continue
      }
      const waiterKey = waiter.request.key
      const idle = idleFor(waiter.request)
      if (idle !== undefined) {
        takeWaiter(at)
        void execute(idle, waiter)
      } else if (failedKeys > 0 && exhausted(waiterKey) !== undefined) {
        // Waits for its own key's worker that is still alive; the files behind it go on.
        at++
      } else if (slots.size + spawning < maxWorkers) {
        if (!startsNow(waiter)) {
          // The workers of its key will take it; the files of other keys behind it go on.
          holding ??= new Set()
          holding.add(waiter.keyId)
          if (holding.size === waitingByKey.size) break
          at++
          continue
        }
        takeWaiter(at)
        const spawn = spawnFor(waiter)
        spawns.add(spawn)
        void spawn.finally(() => spawns.delete(spawn))
      } else {
        // At the limit, with no idle worker that fits: an idle one with another key makes room.
        const other = [...slots].find((slot) => slot.state === 'idle' && usable(slot))
        if (other !== undefined) retire(other)
        return
      }
    }
    // Nothing waits and nothing more will: an idle worker has no next file to be kept for.
    if (draining) {
      for (const slot of slots) if (slot.state === 'idle' && usable(slot)) retire(slot)
    }
  }

  /** The key's planned count (`PoolSizing.planned`) within `maxWorkers` and at least 1, or `undefined`: it ramps. */
  function plannedFor(keyId: string): number | undefined {
    const planned = sizing?.planned?.(keyId)
    if (planned === undefined || !Number.isFinite(planned)) return undefined
    return Math.min(maxWorkers, Math.max(1, Math.floor(planned)))
  }

  /** The key's start cost: measured in this pool, else the one recorded before, else unknown (infinite). */
  function startCostFor(keyId: string): number {
    return (
      keyStartCost(startCosts.get(keyId) ?? { whole: [], ready: [] }, sizing?.startCost?.(keyId)) ??
      Number.POSITIVE_INFINITY
    )
  }

  /**
   * Whether a worker is started for `waiter`'s file now, there being room under `maxWorkers` and
   * no idle worker of its key (`PoolSizing`): always without sizing, and for a key with none alive
   * or starting; below the key's plan (else `initialWorkers`); and past it only with none of the key
   * starting, when `shouldStartAnother` (no plan) or `outgrown` says so. A no sets a re-check for
   * the moment `outgrown` would say yes.
   */
  function startsNow(waiter: Waiter): boolean {
    if (sizing === undefined) return true
    const { keyId } = waiter
    const starting = startingOf(keyId)
    const at = now()
    let live = 0
    const busy: BusyWorker[] = []
    /** The longest a worker past its first file has been on its current one. */
    let warmLongest = 0
    for (const slot of liveOf(waiter.request.key)) {
      live++
      if (slot.busySince === undefined) continue
      const elapsedMs = at - slot.busySince
      busy.push({ elapsedMs, expectedMs: slot.expectedMs })
      if (slot.readyMs === undefined) warmLongest = Math.max(warmLongest, elapsedMs)
    }
    if (live + starting === 0) return true
    const waiting = waitingByKey.get(keyId) ?? 0
    const planned = plannedFor(keyId)
    const before = planned ?? initialWorkers(waiting + live + starting, maxWorkers)
    if (live + starting < before) return true
    if (starting > 0) return false
    const startCostMs = startCostFor(keyId)
    if (planned === undefined) {
      // Before a file other than a worker's first has ended, a file is taken to last at least as
      // long as the one of its key a worker past its first file has been on longest.
      const fileMs = medianSorted(fileTimes) ?? warmLongest
      if (shouldStartAnother({ live, backlogMs: waiting * fileMs, startCostMs })) return true
    }
    if (outgrown(busy, startCostMs)) return true
    recheckLater(keyId, msUntilOutgrown(busy, startCostMs))
    return false
  }

  /** Asks `pump` again in `ms` for the key `keyId` (one re-check per key, the latest wins). */
  function recheckLater(keyId: string, ms: number | undefined): void {
    const set = rechecks.get(keyId)
    if (set !== undefined) timers.clear(set)
    if (ms === undefined) {
      rechecks.delete(keyId)
      return
    }
    rechecks.set(
      keyId,
      timers.set(() => {
        rechecks.delete(keyId)
        pump()
      }, ms),
    )
  }

  /** Adds a start cost sample of the kind `kind` for the key `keyId`, and works out its cost again. */
  function addStartCost(keyId: string, kind: 'whole' | 'ready', ms: number): void {
    let costs = startCosts.get(keyId)
    if (costs === undefined) {
      costs = { whole: [], ready: [] }
      startCosts.set(keyId, costs)
    }
    insertSorted(costs[kind], ms)
  }

  /** The start cost samples of the key `keyId`. */
  function samplesOf(keyId: string): KeyStartCostSamples<{ slotId: number; request: FileRequest }> {
    let own = samples.get(keyId)
    if (own === undefined) {
      own = keyStartCostSamples()
      samples.set(keyId, own)
    }
    return own
  }

  /** Adds worked-out start cost samples of the key `keyId` and reports each (`onStartCost`). */
  function reportStartCosts(
    keyId: string,
    resolved: readonly ResolvedStartCost<{ slotId: number; request: FileRequest }>[],
  ): void {
    for (const { ms, tag } of resolved) {
      addStartCost(keyId, 'whole', ms)
      try {
        sizing?.onStartCost?.(ms, tag.request)
      } catch (error) {
        report(error, 'other', tag.slotId)
      }
    }
  }

  /** Works out and reports every held start cost sample, of one key or of every key. */
  function settleStartCosts(keyId?: string): void {
    for (const [id, own] of samples) {
      if ((keyId === undefined || id === keyId) && own.held > 0) reportStartCosts(id, own.settle())
    }
  }

  /**
   * A file `slot` finished in `ms`: the worker's first is a start cost sample (held until a warm
   * file of its key has ended, `keyStartCostSamples`), any other is kept for the ramp's median
   * file time and lets the key's held samples go. Once the pool is draining and the key has
   * nothing waiting, starting or running but this file, what is still held is worked out now, so
   * the run records it with its history.
   */
  function measured(slot: Slot, waiter: Waiter, ms: number): void {
    if (sizing === undefined) return
    const { readyMs } = slot
    const { keyId } = waiter
    if (readyMs === undefined) {
      insertSorted(fileTimes, ms)
      reportStartCosts(keyId, samplesOf(keyId).other(ms))
    } else {
      slot.readyMs = undefined
      reportStartCosts(
        keyId,
        samplesOf(keyId).first({
          readyMs,
          fileMs: ms,
          expectedMs: waiter.request.expectedMs,
          tag: { slotId: slot.id, request: waiter.request },
        }),
      )
    }
    if (draining && keyIsDone(keyId, slot)) settleStartCosts(keyId)
  }

  /** Whether the key `keyId` has no file waiting, none whose worker is starting, and none running but on `except`. */
  function keyIsDone(keyId: string, except?: Slot): boolean {
    if (waitingByKey.has(keyId)) return false
    for (const waiter of starting.values()) if (waiter.keyId === keyId) return false
    for (const slot of slots) {
      if (slot !== except && slot.state === 'busy' && workerKeyId(slot.key) === keyId) return false
    }
    return true
  }

  async function spawnFor(waiter: Waiter): Promise<void> {
    spawning++
    const workerId = nextWorkerId++
    const workerNumber = takeNumber()
    const { key } = waiter.request
    const { keyId } = waiter
    const state = keyStates.get(keyId) ?? { spawning: 0 }
    keyStates.set(keyId, state)
    state.spawning++
    starting.set(workerId, waiter)
    const startEnd = Promise.withResolvers<Slot | undefined>()
    startEnds.set(workerId, startEnd.promise)
    const doneStarting = (started?: Slot): void => {
      starting.delete(workerId)
      retireOnStart.delete(workerId)
      startEnds.delete(workerId)
      startEnd.resolve(started)
      spawning--
      state.spawning--
      if (state.spawning === 0 && state.failure === undefined) keyStates.delete(keyId)
    }
    const route: Slot['route'] = { handler: undefined }
    let slot: Slot
    try {
      const init = initOf(key, workerId, workerNumber, waiter.request.job.project)
      const spawnedAt = now()
      const transport = await factory.create(init, controller.signal)
      const readyMs = sizing === undefined ? undefined : Math.max(0, now() - spawnedAt)
      if (readyMs !== undefined) addStartCost(keyId, 'ready', readyMs)
      const connection = connectWorker(transport, {
        methods: deps.methods,
        onEvents: (events) =>
          route.handler !== undefined
            ? route.handler(events)
            : deps.onIdleEvents?.(workerId, events),
        ...(deps.onError === undefined
          ? {}
          : { onError: (error) => deps.onError?.(error, 'other', workerId) }),
      })
      slot = {
        id: workerId,
        key,
        transport,
        connection,
        // A kill can't end a worker that shares this process: what winds down in it is not waited
        // for once the force signal has come (without one, nothing races the never-settling promise).
        gone:
          sharesProcess && deps.forceSignal !== undefined
            ? Promise.race([connection.exited, forced.promise])
            : connection.exited,
        route,
        state: 'idle',
        stopped: undefined,
        exit: undefined,
        diedBusy: false,
        killedFor: undefined,
        files: 0,
        retireAfter: retireOnStart.delete(workerId),
        projects: new Set(startingProjects(waiter.request)),
        readyMs,
        busySince: undefined,
        expectedMs: undefined,
      }
      transport.onExit((exit) => {
        slot.exit = exit
        slot.diedBusy = slot.state === 'busy'
      })
    } catch (error) {
      // A worker that was killed because the pool closed is not a start failure to count.
      numbersHeld.delete(workerNumber)
      if (controller.signal.aborted) {
        doneStarting()
        waiter.resolve({ type: 'aborted' })
        return
      }
      const failure: StartFailure = { count: (state.failure?.count ?? 0) + 1, workerId, error }
      if (state.failure === undefined) failedKeys++
      state.failure = failure
      doneStarting()
      waiter.resolve(startFailed(failure))
      pump()
      return
    }
    if (state.failure !== undefined) {
      state.failure = undefined
      failedKeys--
    }
    doneStarting(slot)
    slots.add(slot)
    void slot.connection.exited.then(() => {
      numbersHeld.delete(workerNumber)
      reportExit(slot)
      forget(slot)
    })
    // `close` may have come while the worker was starting: it is stopped, and the file not run.
    if (controller.signal.aborted) waiter.resolve({ type: 'aborted' })
    else if (givenUp.has(waiter)) {
      // `interrupt` gave the file up: the worker is kept for the next one.
      waiter.resolve({ type: 'aborted' })
      if (slot.retireAfter) retire(slot)
      else pump()
    } else {
      const running = execute(slot, waiter)
      // Ready, and busy with its file: the sizing asks again, now that this key's start cost is
      // known and a file may have run long enough to call for another worker.
      if (sizing !== undefined) pump()
      await running
    }
  }

  /**
   * Whether the worker must not take another file: it ran its share, or holds too much memory, or
   * it is at the `process` tier, where a worker is the one file's own (T2.11). A worker that
   * shares the process measures the whole coordinator, which no replacement frees (Jest's
   * `--runInBand` recycles nothing either): only the file count applies to its memory.
   */
  function worn(slot: Slot, done: FileDone): boolean {
    if (slot.key.isolation === 'process') return true
    if (maxFilesPerWorker !== undefined && slot.files >= maxFilesPerWorker) return true
    return recycleLimit !== undefined && done.memoryBytes > recycleLimit
  }

  /**
   * Sends the file to the worker and resolves with its `fileDone`, `'forced'` for an inline
   * worker that was given up on, or `'cancelled'` for a file `cancelQueued` gave up while its
   * `onStart` ran (it is never sent). The deadline and the event route end with the call, before the
   * pool hands the worker its next file (`pump` may set the route again).
   */
  async function send(
    slot: Slot,
    request: FileRequest,
    project: WorkerProject | undefined,
  ): Promise<FileDone | 'forced' | 'cancelled'> {
    let deadline: NodeJS.Timeout | undefined
    try {
      await request.onStart?.(slot.id)
      if (cancelled) return 'cancelled'
      if (fileTimeoutMs !== undefined) {
        // From when the job is sent: `onStart` is the run's own hook and may take a while.
        deadline = setTimeout(() => kill(slot, 'deadline'), fileTimeoutMs)
      }
      const stale = request.staleModules?.(slot.id)
      const job =
        stale === undefined || stale.length === 0
          ? request.job
          : { ...request.job, staleModules: stale }
      const running = slot.connection.run(job, project)
      // From now on the worker has the project (a boot that fails is its files' to report).
      if (project !== undefined) slot.projects.add(project.identity)
      if (!sharesProcess || deps.forceSignal === undefined) return await running
      const done = await Promise.race([running, forced.promise])
      // An inline worker can't be killed from outside: the file is given up on, and its `run`,
      // which settles whenever the worker ends, is no one's concern any more.
      if (done === 'forced') running.catch(() => {})
      return done
    } finally {
      clearTimeout(deadline)
      slot.route.handler = undefined
    }
  }

  /** Runs the waiter's file on `slot` and resolves the waiter with how it ended. */
  async function execute(slot: Slot, waiter: Waiter): Promise<void> {
    const { request } = waiter
    let project: WorkerProject | undefined
    try {
      project = projectToSend(slot, request)
    } catch (error) {
      // The file is never sent and the worker stays idle, for the next file.
      waiter.resolve(startFailed({ workerId: slot.id, error }))
      queueMicrotask(pump)
      return
    }
    slot.state = 'busy'
    slot.route.handler = request.onEvents
    const first = slot.files === 0
    if (sizing !== undefined) {
      slot.busySince = now()
      slot.expectedMs = request.expectedMs
    }
    try {
      const done = await send(slot, request, project)
      const sentAt = slot.busySince
      slot.busySince = undefined
      if (typeof done !== 'string' && sentAt !== undefined) {
        measured(slot, waiter, Math.max(0, now() - sentAt))
      }
      if (done === 'forced') {
        waiter.resolve({ type: 'aborted' })
        return
      }
      if (done === 'cancelled') {
        // The worker ran nothing: it is kept, idle.
        slot.state = 'idle'
        if (slot.retireAfter) retire(slot)
        else pump()
        waiter.resolve({ type: 'aborted' })
        return
      }
      slot.state = 'idle'
      slot.files++
      try {
        request.onDone?.(done)
      } catch (error) {
        report(error, 'other', slot.id)
      }
      if (
        (done.leakedGlobals.length > 0 && recycleOnLeak) ||
        worn(slot, done) ||
        slot.retireAfter
      ) {
        retire(slot)
      } else pump()
      waiter.resolve({ type: 'done', workerId: slot.id, done, ...(first ? { first: true } : {}) })
    } catch (error) {
      slot.busySince = undefined
      const exit = workerExitOf(error)
      // A worker that died of SIGINT, SIGTERM or SIGHUP as the run is being cancelled (one signal
      // to the whole process group): the run's own signal may come a moment after the exit.
      if (exit !== undefined && diedOfRunSignal(exit) && slot.killedFor === undefined) {
        await cancelledSoon()
      }
      // Killed by an abort of the pool, or by `interrupt`: the file was given up, not crashed.
      if (controller.signal.aborted || slot.killedFor === 'abort')
        waiter.resolve({ type: 'aborted' })
      else if (exit !== undefined) {
        forget(slot)
        waiter.resolve({ type: 'crashed', workerId: slot.id, exit })
      } else {
        // The file's handler threw, or the link failed: the worker's state is unknown.
        slot.state = 'idle'
        retire(slot)
        waiter.resolve({ type: 'failed', workerId: slot.id, error })
      }
    }
  }

  if (deps.signal?.aborted === true) abort()
  else deps.signal?.addEventListener('abort', abort, { once: true })
  if (deps.forceSignal?.aborted === true) forceKill()
  else deps.forceSignal?.addEventListener('abort', forceKill, { once: true })

  return {
    run(request) {
      if (controller.signal.aborted || cancelled) return Promise.resolve({ type: 'aborted' })
      return new Promise<PoolOutcome>((resolve) => {
        addWaiter({ request, keyId: workerKeyId(request.key), resolve })
        pump()
      })
    },
    drain() {
      draining = true
      for (const keyId of samples.keys()) if (keyIsDone(keyId)) settleStartCosts(keyId)
      pump()
    },
    cancelQueued() {
      cancelled = true
      settleWaiters({ type: 'aborted' })
      // A file whose worker is still starting is given up too; the worker is kept (`givenUp`).
      for (const waiter of starting.values()) {
        givenUp.add(waiter)
        waiter.resolve({ type: 'aborted' })
      }
      // Nothing more will come, and what is left is running: idle workers have no next file.
      draining = true
      pump()
    },
    cancelRunning(reason) {
      for (const slot of slots) {
        if (slot.state === 'busy' && usable(slot)) slot.connection.cancel(reason)
      }
    },
    interrupt(options) {
      settleWaiters({ type: 'aborted' })
      for (const waiter of starting.values()) {
        givenUp.add(waiter)
        waiter.resolve({ type: 'aborted' })
      }
      if (options?.keepRunning === true) return
      for (const slot of slots) if (slot.state === 'busy') kill(slot, 'abort')
    },
    resetFailures() {
      for (const [keyId, state] of keyStates) {
        if (state.failure === undefined || state.spawning > 0) continue
        state.failure = undefined
        failedKeys--
        keyStates.delete(keyId)
      }
    },
    retire(which) {
      const leaving: Promise<unknown>[] = []
      for (const slot of slots) {
        if (slot.exit !== undefined || !which(slot.key, slot.projects)) continue
        // One already stopping or being killed is only waited for.
        if (usable(slot)) {
          if (slot.state === 'idle') retire(slot)
          else slot.retireAfter = true
        }
        leaving.push(slot.gone)
      }
      for (const [workerId, waiter] of starting) {
        if (!which(waiter.request.key, new Set(startingProjects(waiter.request)))) continue
        retireOnStart.add(workerId)
        const end = startEnds.get(workerId)
        if (end !== undefined) leaving.push(end.then((started) => started?.gone))
      }
      return Promise.allSettled(leaving).then(() => {})
    },
    close() {
      closing ??= (async () => {
        // A start cost sample no warm file came for is still the machine's: never dropped.
        settleStartCosts()
        deps.signal?.removeEventListener('abort', abort)
        abort()
        await Promise.allSettled([...spawns])
        for (const slot of slots) retire(slot)
        try {
          // A force signal that comes while workers are still stopping must still reach them.
          await Promise.all([...stops])
        } finally {
          deps.forceSignal?.removeEventListener('abort', forceKill)
        }
      })()
      return closing
    },
  }
}
