// The worker's side of the protocol (Track 9 §Wire protocol): `ready`, then `start`, then one
// `run` at a time. After each file it lets pending microtasks finish, flushes stdio (Vitest found
// it is otherwise lost on terminate), and queues `fileDone` behind the file's packs, so the file's
// events and output always arrive first. The runtime that actually runs a file is the runner's
// (U1, B10); this file knows nothing about tests. On `stop` it lets the runner tear down, then
// sends `stopped`.
import { AsyncLocalStorage } from 'node:async_hooks'
import { createRpc, type RpcOptions, serializeError } from '@provino/rpc'
import type {
  CoordinatorMethods,
  FileJob,
  RpcClient,
  SerializedError,
  SnapshotFileReport,
  TaskId,
  WorkerInit,
  WorkerMethods,
  WorkerPort,
  WorkerProject,
} from '@provino/types'
import {
  type ConsoleCapture,
  createConsoleCapture,
  type InstalledCapture,
  setAsideOuterConsole,
  type WritableLike,
} from './console.ts'
import { memoryAfterFile, usedHeapBytes } from './internal/memory.ts'
import { fileTierOf } from './internal/runtime/tier.ts'
import { createPacker, type Packer, type PackerOptions } from './packer.ts'
import { flushStdio } from './stdio.ts'
import { NativeAbortController, nextMacrotask } from './timers.ts'

/**
 * What a worker's runner sees once the worker has started.
 * @beta
 */
export interface WorkerContext {
  readonly init: WorkerInit
  /** Calls into the coordinator. */
  readonly coordinator: RpcClient<CoordinatorMethods>
  /** Where the runtime sends its events: the packer, an `EventSink`. */
  readonly sink: Packer
  /**
   * The console of the file now running, to install as that file's `console`; a new object for
   * each file (one for the worker under isolation `none`), so a start context's is replaced before
   * the first file.
   */
  readonly console: ConsoleCapture['console']
}

/**
 * What a runner sees while it runs one file.
 * @beta
 */
export interface FileContext extends WorkerContext {
  readonly job: FileJob
  /**
   * The project the file names (`FileJob.project`), as the coordinator sent it to this worker with
   * this file or an earlier one, when it is not the one the worker started with: what the runner
   * boots the project from on its first file here.
   */
  readonly bootProject?: WorkerProject
  /** Aborted when the coordinator sends `cancel`, or the coordinator goes away. */
  readonly signal: AbortSignal
}

/**
 * What a runner reports about a finished file.
 * @beta
 */
export interface FileOutcome {
  /** Handles still open after the file's teardown (Track 2's leak detector). */
  readonly leakedHandles?: number
  /**
   * Global keys the file left behind that its environment could not remove (decision D22), as
   * strings. They go out as `fileDone.leakedGlobals`, so the pool can recycle the worker. Absent
   * or empty for a clean file. The runner sends the matching `console` warning itself.
   */
  readonly leakedGlobals?: readonly string[]
  /**
   * What the file's snapshot state ended with (the `.snap` is already written). It goes out as
   * `fileDone.snapshot`; the coordinator adds the files up. Absent for a runner that keeps no
   * snapshot state, or a file that never collected its tests.
   */
  readonly snapshot?: SnapshotFileReport
  /**
   * `FileJob.logHeapUsage`: the heap in bytes after the file ran and before its teardown
   * (`fileDone.heapUsedBytes`).
   */
  readonly heapUsedBytes?: number
  /**
   * `FileJob.detectLeaks`: asked once the runner has returned and the file's own frames are gone,
   * so it can tell whether anything still holds what the file used. The answer is
   * `fileDone.leaks`. It must hold the file's objects only weakly.
   */
  readonly isLeaking?: (signal: AbortSignal) => Promise<boolean>
  /**
   * The modules the file loaded (absolute paths: its setup files, the test file and what they
   * import), as the loader reports them. They go out as one `deps` event before `fileDone`, for
   * affected-test selection (T9.12). Absent for a runner with no loader.
   */
  readonly deps?: readonly string[]
  /**
   * The node_modules files the loader learned, while the file ran, to evaluate per file (D127):
   * `fileDone.reevaluated`.
   */
  readonly reevaluated?: readonly string[]
}

/**
 * Runs test files in a worker. B10 supplies the real one (loader → core → expect).
 * @beta
 */
export interface WorkerRunner {
  start?(context: WorkerContext): void | Promise<void>
  runFile(context: FileContext): Promise<FileOutcome | undefined>
  /**
   * Tears down what `start` and the files left: called once, on the coordinator's `stop`, after
   * every queued file has finished and before `stopped` is sent. It runs even when `start`
   * threw, so it must cope with a half-built worker. It is not called if `start` never came.
   * What it throws is reported as an unhandled error with no owner, and `stopped` is sent anyway.
   * One that never settles holds `stopped` back until the coordinator's stop timeout kills the
   * worker.
   *
   * It is also called, best-effort, when the link goes away before any `stop` came (the
   * coordinator was killed, or `terminate(true)` closed the link of an inline worker, which
   * shares this process with the next one): without it the matcher slot, the loader and the
   * environment would stay installed. Nothing can be sent then, so what it throws or emits is
   * dropped. It queues behind the file running now, so a file that is still running delays it:
   * the link closing cancels that file (core gives up its running test's body and skips the rest),
   * but a hook, a teardown or a synchronous loop it is in runs to its end first. The promise
   * `startWorker` returns settles only after this stop has, so whoever awaits the worker's main
   * (the inline transport) knows the teardown is over.
   */
  stop?(context: WorkerContext): void | Promise<void>
  /**
   * Called once, synchronously, when the link closes before the runner has stopped (the coordinator
   * was killed, or `terminate(true)` closed an inline worker's link), before the best-effort `stop`
   * is queued: nothing will reach this worker again, though a file still running holds its `stop`
   * back. The runtime runner marks what it installed process-wide as stopped, so a worker that boots
   * in this process meanwhile doesn't adopt it (`internal/runtime/process-globals.ts`).
   */
  abandon?(): void
}

/**
 * Options for `startWorker`.
 * @beta
 */
export interface StartWorkerOptions {
  readonly packer?: PackerOptions
  readonly console?: {
    /** The task running now, for console attribution. Default: always `null`. */
    readonly currentTaskId?: () => TaskId | null
    /**
     * Patch `globalThis.console` and `process.stdout`/`stderr`. Default: on, except for an inline
     * worker, which shares them with the coordinator.
     */
    readonly global?: boolean
    /** Streams to patch instead of `process.stdout`/`stderr`. */
    readonly streams?: { readonly stdout: WritableLike; readonly stderr: WritableLike }
  }
  /** Serializes an RPC handler's error. Default: `@provino/rpc`'s. */
  readonly serializeError?: (error: unknown) => SerializedError
}

/**
 * Speaks the worker side of the protocol on `port`, running files with `runner`. Resolves once the
 * worker has stopped, or the coordinator has gone away and the runner's best-effort `stop` (see
 * `WorkerRunner.stop`) has settled.
 * @beta
 */
export function startWorker(
  port: WorkerPort,
  runner: WorkerRunner,
  options: StartWorkerOptions = {},
): Promise<void> {
  const packer = createPacker((message) => port.send(message), options.packer)
  const capture = createConsoleCapture({
    emit: (event) => packer.emit(event),
    currentTaskId: options.console?.currentTaskId ?? (() => null),
    // The policy arrives with `init`, after the capture is made.
    origin: () => init?.config.policy.orchestrator.consoleOrigin === 'stack',
    // A `none` worker's files share everything, its environment included, which keeps the console
    // it was set up with: they share one console object too.
    perFile: () => init === undefined || fileTierOf(init) !== 'none',
  })
  let init: WorkerInit | undefined
  let installed: InstalledCapture | undefined
  /**
   * The console a file gets under `orchestrator.console: 'pass-through'`: the one the worker found,
   * with nothing installed, so what a file writes reaches the worker's own streams.
   */
  let passedConsole: Console | undefined
  /** An outer worker's console capture, set aside for this worker's life (`process-globals.ts`). */
  let restoreOuterConsole: (() => void) | undefined
  let finished = false
  /** Set when a `stop` arrives, or when the link's exit queued the best-effort one: `runner.stop` runs once. */
  let stopQueued = false
  const { promise: done, resolve: resolveDone } = Promise.withResolvers<void>()
  /** Settles once `runner.stop` has (or there was none to call): the link going away waits for it. */
  const { promise: runnerStopped, resolve: resolveRunnerStopped } = Promise.withResolvers<void>()
  /** Work in arrival order: start, each run, stop. A failed step never blocks the next. */
  let queue: Promise<void> = Promise.resolve()
  /** Set when `runner.start` threw: every file is then charged with that error, unrun. */
  let startFailure: { readonly error: unknown } | undefined
  /** One controller per file received and not finished: a `cancel` aborts them all. */
  const controllers = new Map<number, AbortController>()
  /**
   * Every project the coordinator sent this worker, by identity, kept from the moment its `run`
   * arrives: a file that carried one may be cancelled before it runs, and the coordinator then
   * counts the project as sent, so a later file of it comes without and boots from here.
   */
  const sentProjects = new Map<string, WorkerProject>()
  /** The id of each module path this worker has sent in a `deps` event (the coordinator keeps the same table). */
  const interned = new Map<string, number>()

  const rpcOptions: RpcOptions =
    options.serializeError === undefined ? {} : { serializeError: options.serializeError }
  const coordinator = createRpc<WorkerMethods, CoordinatorMethods>(
    port,
    { memoryUsage: () => usedHeapBytes() },
    rpcOptions,
  )

  const context = (): WorkerContext => ({
    init: init as WorkerInit,
    coordinator,
    sink: packer,
    console: passedConsole ?? capture.console,
  })

  const abortAll = (reason: Error): void => {
    for (const controller of controllers.values()) controller.abort(reason)
  }

  /**
   * In band, what runs inside a file (its imports, tests, hooks and the work they leave behind)
   * carries this store, and a console call without it is the coordinator's own (a reporter's):
   * it goes to the console the capture replaced.
   */
  const inFile = new AsyncLocalStorage<true>()

  /** Nothing is left to report to: aborts every file, keeps queued ones from starting, restores the console. */
  const finish = (): void => {
    if (finished) return
    finished = true
    abortAll(new Error('The coordinator went away'))
    installed?.restore()
  }

  /**
   * Once the runner has stopped: the console is given back for good. A file that was still running
   * when `finish` restored it ends with its environment's teardown, which puts back the console it
   * found (the capture's); this undoes that.
   */
  const releaseConsole = (): void => {
    installed?.restore()
    installed = undefined
    restoreOuterConsole?.()
    restoreOuterConsole = undefined
  }

  /**
   * Calls `runner.stop` if the worker started, once, and gives `onError` what it throws. Never
   * throws itself.
   */
  const stopRunner = async (onError: (error: unknown) => void): Promise<void> => {
    try {
      if (init !== undefined) await runner.stop?.(context())
    } catch (error) {
      onError(error)
    } finally {
      resolveRunnerStopped()
    }
  }

  /**
   * Lets the microtasks the file left behind run (a floating `.then` that still logs), and flushes
   * stdio, so `afterSent` then queues behind everything the file wrote.
   */
  const settle = async (): Promise<void> => {
    await nextMacrotask()
    await (installed === undefined ? flushStdio() : installed.flush())
  }

  /**
   * Reports an error the runner didn't, as an unhandled error charged to `ownerId`, with the origin
   * `runner`: it is the worker's own step that failed (the environment's teardown, say), not the
   * file's code, which a result builder may need to tell apart. Never throws.
   */
  const charge = (error: unknown, ownerId: TaskId | null): void => {
    let serialized: SerializedError
    try {
      serialized = (options.serializeError ?? serializeError)(error)
    } catch {
      serialized = serializeError(error)
    }
    packer.emit({
      type: 'unhandled-error',
      ownerId,
      lastTestId: null,
      origin: 'runner',
      error: serialized,
      t: performance.now(),
    })
  }

  const enqueue = (work: () => Promise<void>): void => {
    queue = queue.then(work).catch((error: unknown) => charge(error, null))
  }

  const runOne = async (seq: number, job: FileJob): Promise<void> => {
    const controller = controllers.get(seq)
    // The coordinator is gone: a queued file never starts.
    if (finished || controller === undefined) return
    // Each file gets a fresh console, a new object: a method it replaced, an open group, a count or
    // a timer stays with its file.
    capture.reset()
    let leakedHandles = 0
    let leakedGlobals: readonly string[] = []
    let snapshot: SnapshotFileReport | null = null
    let heapUsedBytes: number | undefined
    let reevaluated: readonly string[] | undefined
    let isLeaking: ((signal: AbortSignal) => Promise<boolean>) | undefined
    try {
      if (startFailure !== undefined) throw startFailure.error
      const bootProject = job.project === undefined ? undefined : sentProjects.get(job.project)
      const file = {
        ...context(),
        job,
        signal: controller.signal,
        ...(bootProject === undefined ? {} : { bootProject }),
      }
      const outcome = await (init?.captureConsole === true
        ? inFile.run(true, () => runner.runFile(file))
        : runner.runFile(file))
      leakedHandles = outcome?.leakedHandles ?? 0
      leakedGlobals = outcome?.leakedGlobals ?? []
      snapshot = outcome?.snapshot ?? null
      heapUsedBytes = outcome?.heapUsedBytes
      reevaluated = outcome?.reevaluated
      isLeaking = outcome?.isLeaking
      if (outcome?.deps !== undefined) {
        // Each path crosses the link once per worker; after that it is its id.
        const added: string[] = []
        const ids: number[] = []
        for (const path of outcome.deps) {
          let id = interned.get(path)
          if (id === undefined) {
            id = interned.size
            interned.set(path, id)
            added.push(path)
          }
          ids.push(id)
        }
        packer.emit({ type: 'deps', fileId: job.fileId, added, ids, t: performance.now() })
      }
    } catch (error) {
      // The runtime reports test failures as events; a runner that throws is a bug, charged to the file.
      charge(error, job.fileId)
    }
    // The leak check runs outside the file's frames, the runner's included (Jest's `runTest` asks
    // after `runTestInternal` returned). The file's controller is still live, so `cancel` ends the wait.
    // It is part of the file's time (the coordinator's `fileTimeoutMs` runs until `fileDone`): the
    // check is ten ticks and a collection, and a hung one is what that deadline is for.
    let leaks = false
    try {
      if (isLeaking !== undefined) leaks = await isLeaking(controller.signal)
    } catch (error) {
      charge(error, job.fileId)
    } finally {
      controllers.delete(seq)
    }
    await settle()
    // Over the pool's limit, the heap is collected once and measured again: the pool replaces the
    // worker for what it still holds, not for garbage (`memoryAfterFile`).
    const memoryBytes = memoryAfterFile(init?.memoryLimitBytes)
    packer.afterSent(() =>
      port.send({
        t: 'fileDone',
        seq,
        memoryBytes,
        leakedHandles,
        leakedGlobals,
        ...(snapshot === null ? {} : { snapshot }),
        ...(leaks ? { leaks: true as const } : {}),
        ...(heapUsedBytes === undefined ? {} : { heapUsedBytes }),
        ...(reevaluated === undefined ? {} : { reevaluated }),
      }),
    )
  }

  port.onExit(() => {
    // The link went away: files are aborted and the console is given back at once, and nothing can
    // be sent now. But an inline worker lives in the coordinator's process, so the slot, the loader
    // and the environment it installed must not outlive it (the next worker would find the matcher
    // slot taken): without a `stop` of its own the runner gets a best-effort one, and `done` waits
    // for it, because that is when this worker has ended. The file still running ends with its
    // environment's teardown, which puts the capture's console back on the global, so the console
    // is given back again once the runner has stopped. Errors have nowhere to go.
    finish()
    if (init !== undefined) runner.abandon?.()
    if (!stopQueued) {
      stopQueued = true
      enqueue(() => stopRunner(() => {}))
    }
    void runnerStopped.then(() => {
      releaseConsole()
      resolveDone()
    })
  })
  port.onMessage((message) => {
    switch (message.t) {
      case 'start': {
        init = message.init
        restoreOuterConsole = setAsideOuterConsole()
        // A run in band captures `console` only: the streams are the coordinator's own, and the
        // reporters write to them.
        const inBand = init.captureConsole === true
        const streams = options.console?.streams ?? (inBand ? discardedStreams() : undefined)
        // A fork, a thread or a run in band captures: its stream writes become console events.
        const captures = options.console?.global ?? (inBand || init.key.pool !== 'inline')
        // A `realm` file's `console` is its own context's (its environment installs the capture's
        // there), so the worker's main global keeps the console it has, as Jest's main context does;
        // its streams are still captured.
        const global =
          captures && (options.console?.global !== undefined || fileTierOf(init) !== 'realm')
        if (init.config.policy.orchestrator.console === 'pass-through') {
          // No capture: a file's console and stream writes go to the worker's own streams (the
          // coordinator forwards a fork's or a thread's), and no reporter hears of them.
          passedConsole = globalThis.console
        } else if (streams !== undefined || captures) {
          installed = capture.install(
            streams ?? { stdout: process.stdout, stderr: process.stderr },
            global ? (globalThis as { console: Console }) : undefined,
            inBand ? { passThrough: () => inFile.getStore() !== true } : {},
          )
        }
        enqueue(async () => {
          try {
            await runner.start?.(context())
          } catch (error) {
            startFailure = { error }
          }
        })
        return
      }
      case 'run':
        controllers.set(message.seq, new NativeAbortController())
        if (message.bootProject !== undefined) {
          sentProjects.set(message.bootProject.identity, message.bootProject)
        }
        enqueue(() => runOne(message.seq, message.job))
        return
      case 'ack':
        packer.ack(message.pack)
        return
      case 'cancel':
        // It covers the running file and every file already queued; later runs are new work.
        abortAll(new Error(`Cancelled: ${message.reason}`))
        return
      case 'stop':
        stopQueued = true
        enqueue(async () => {
          // The queue has drained: every file received before `stop` has sent its `fileDone`.
          // `stopped` is how the coordinator knows the worker ended cleanly; a failed teardown is
          // news for the run, not a reason to withhold it.
          await stopRunner((error) => charge(error, null))
          await settle()
          const { promise: stopped, resolve } = Promise.withResolvers<void>()
          packer.afterSent(() => {
            port.send({ t: 'stopped' })
            resolve()
          })
          await stopped
          port.close()
          finish()
          releaseConsole()
          resolveDone()
        })
        return
      case 'call':
      case 'reply':
        return // the RPC layer's
      default:
        return message satisfies never
    }
  })
  port.send({ t: 'ready' })
  return done
}

/** Stand-ins for stdout and stderr that nothing writes to: the capture patches them and no more. */
function discardedStreams(): { readonly stdout: WritableLike; readonly stderr: WritableLike } {
  // `writableLength` 0 is what lets the capture's flush finish without waiting for a callback.
  const stream = (): WritableLike =>
    ({ writableLength: 0, write: () => true }) as unknown as WritableLike
  return { stdout: stream(), stderr: stream() }
}
