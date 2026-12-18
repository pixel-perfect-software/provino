// The pool over fake transports (no processes): lazy spawn, the worker limit, reuse by key,
// replacement after a leak or a crash, start failures, abort and close.
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import type {
  CoordinatorToWorker,
  FileJob,
  PoolKind,
  PoolOptions,
  TaskId,
  Transport,
  TransportFactory,
  WorkerEvent,
  WorkerExit,
  WorkerInit,
  WorkerKey,
  WorkerToCoordinator,
} from '@provino/types'
import { describe, it } from 'provino'
import { OrchestratorError } from './errors.ts'
import { workerKeyId, workerKeyOf } from './key.ts'
import {
  createPool,
  defaultMaxWorkers,
  type FileRequest,
  type Pool,
  type PoolDeps,
} from './pool.ts'
import type { StartCostSample } from './sizing.ts'
import { firstFileCostMs, predictedTime } from './sizing.ts'
import {
  cloneState,
  coldStartScenario,
  emptyState,
  type ModelFile,
  type ModelKey,
  type ModelRun,
  type ModelScenario,
  recordedOf,
  runModel,
  shortFiles,
} from './sizing-model.ts'

/** How a fake worker treats a file, by its name. */
type Plan =
  | 'ok'
  | 'leak'
  | 'crash'
  | 'hang'
  | 'big'
  | 'late-console'
  | 'idle-console'
  // Never finishes by itself; when it is killed, its `fileDone` (already on the way) arrives first.
  | 'done-while-killed'

interface Fake {
  readonly factory: TransportFactory
  /** Worker ids in the order they were started. */
  readonly started: number[]
  /** Workers that have exited, by id. */
  readonly exited: Set<number>
  /** The most files running at once. */
  readonly peak: () => number
  /** Files each worker ran, by worker id. */
  readonly ran: Map<number, string[]>
  /**
   * Ends a worker the way the operating system would: killed, unless `exit` says otherwise (a
   * signal sent to the process group, say). Also what ends one that `unkillable` kept alive.
   */
  readonly end: (workerId: number, exit?: WorkerExit) => void
  /**
   * Every job a worker was sent, with the id of that worker, and the identity of the project sent
   * with it (`WorkerProject`), when one was.
   */
  readonly jobs: { readonly workerId: number; readonly job: FileJob; readonly project?: string }[]
  /** The init each worker was started with, in the order the factory was asked. */
  readonly inits: WorkerInit[]
}

function fake(
  plan: (file: string) => Plan,
  createFails: (attempt: number, init: WorkerInit) => boolean = () => false,
  extra: {
    /** How long `create` takes; aborting its signal ends it early, as a transport would. */
    readonly createMs?: number
    /** How a worker ends when told to stop. */
    readonly stopExit?: WorkerExit
    /** A worker that never finishes a graceful stop: only a kill ends it. */
    readonly slowStop?: boolean
    /** A worker that no stop and no kill ends: only `Fake.end` does (code stuck in-process). */
    readonly unkillable?: boolean
    /** The transport kind the factory and its workers report. Default: `'inline'`. */
    readonly kind?: PoolKind
    /** The factory's `sharesProcess`: its workers run in this process, so a kill can't end one. */
    readonly sharesProcess?: boolean
    /** A simulated clock: `create` takes `startMs` on it and each file `fileMs`, nothing in real time. */
    readonly sim?: Sim
    /** How long `create` takes on `sim`: what starting a worker costs. */
    readonly startMs?: number
    /** How long each file takes on `sim`, by its name and whether it is its worker's first. */
    readonly fileMs?: (file: string, first: boolean) => number
  } = {},
): Fake {
  const started: number[] = []
  const exited = new Set<number>()
  const ran = new Map<number, string[]>()
  const jobs: Fake['jobs'] = []
  const inits: WorkerInit[] = []
  const enders = new Map<number, (exit?: WorkerExit) => void>()
  let attempts = 0
  let running = 0
  let peak = 0
  const kind = extra.kind ?? 'inline'
  const factory: TransportFactory = {
    kind,
    ...(extra.sharesProcess === true ? { sharesProcess: true } : {}),
    async create(init: WorkerInit, signal?: AbortSignal): Promise<Transport> {
      attempts++
      inits.push(init)
      if (extra.sim !== undefined) await extra.sim.sleep(extra.startMs ?? 0)
      if (extra.createMs !== undefined) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, extra.createMs)
          signal?.addEventListener('abort', () => {
            clearTimeout(timer)
            reject(new Error('killed while starting'))
          })
        })
      }
      if (createFails(attempts, init)) throw new Error(`worker ${init.workerId} would not start`)
      started.push(init.workerId)
      const messages: ((message: WorkerToCoordinator) => void)[] = []
      const exits: ((exit: WorkerExit) => void)[] = []
      let exit: WorkerExit | undefined
      let current: string | undefined
      let finishInFlight: (() => void) | undefined
      const finish = (workerExit: WorkerExit): void => {
        if (exit !== undefined) return
        exit = workerExit
        exited.add(init.workerId)
        if (current !== undefined) running--
        for (const listener of exits) listener(workerExit)
      }
      const emit = (message: WorkerToCoordinator): void => {
        for (const listener of messages) listener(message)
      }
      enders.set(init.workerId, (workerExit) =>
        finish(workerExit ?? { type: 'signal', signal: 'SIGKILL', likelyOom: false }),
      )
      const transport: Transport = {
        kind,
        pid: undefined,
        send(message: CoordinatorToWorker) {
          if (message.t === 'stop' && extra.slowStop !== true && extra.unkillable !== true) {
            setImmediate(() => finish(extra.stopExit ?? { type: 'exit', code: 0 }))
          }
          if (message.t !== 'run') return
          const { seq, job } = message
          current = job.file
          running++
          peak = Math.max(peak, running)
          const first = (ran.get(init.workerId)?.length ?? 0) === 0
          ran.set(init.workerId, [...(ran.get(init.workerId) ?? []), job.file])
          jobs.push({
            workerId: init.workerId,
            job,
            ...(message.bootProject === undefined ? {} : { project: message.bootProject.identity }),
          })
          const behaviour = plan(job.file)
          if (behaviour === 'done-while-killed') {
            finishInFlight = () => {
              running--
              current = undefined
              emit({ t: 'fileDone', seq, memoryBytes: 1, leakedHandles: 0, leakedGlobals: [] })
            }
          }
          const after = (then: () => void): void => {
            if (extra.sim === undefined) setImmediate(then)
            else void extra.sim.sleep(extra.fileMs?.(job.file, first) ?? 0).then(then)
          }
          after(() => {
            if (behaviour === 'hang' || behaviour === 'done-while-killed') return
            if (behaviour === 'crash') {
              finish({ type: 'signal', signal: 'SIGSEGV', likelyOom: false })
              return
            }
            if (behaviour === 'late-console') {
              emit({ t: 'pack', pack: 0, events: [consoleEvent(job.file)] })
            }
            running--
            current = undefined
            if (behaviour === 'idle-console') {
              setImmediate(() => emit({ t: 'pack', pack: 0, events: [consoleEvent(job.file)] }))
            }
            emit({
              t: 'fileDone',
              seq,
              memoryBytes: behaviour === 'big' ? 10_000 : 1,
              leakedHandles: 0,
              leakedGlobals: behaviour === 'leak' ? ['leaked'] : [],
            })
          })
        },
        onMessage(listener) {
          messages.push(listener)
          return () => {}
        },
        onExit(listener) {
          if (exit !== undefined) listener(exit)
          else exits.push(listener)
          return () => {}
        },
        async terminate(force, timeout) {
          if (exit !== undefined) return
          if (extra.unkillable === true) {
            await new Promise<void>((resolve) => exits.push(() => resolve()))
            return
          }
          if (finishInFlight !== undefined) {
            // The worker finished its file just as it was killed: the message arrives, then the exit.
            finishInFlight()
            finishInFlight = undefined
            await new Promise((resolve) => setImmediate(resolve))
            finish({ type: 'signal', signal: 'SIGKILL', likelyOom: false })
          } else if (force) {
            finish(
              timeout === undefined
                ? { type: 'signal', signal: 'SIGKILL', likelyOom: false }
                : { type: 'timeout', ...timeout },
            )
          } else if (extra.slowStop === true) {
            await new Promise<void>((resolve) => exits.push(() => resolve()))
          } else {
            await new Promise((resolve) => setImmediate(resolve))
            finish(extra.stopExit ?? { type: 'exit', code: 0 })
          }
        },
      }
      return transport
    },
  }
  return {
    factory,
    started,
    exited,
    peak: () => peak,
    ran,
    end: (id, exit) => enders.get(id)?.(exit),
    jobs,
    inits,
  }
}

const consoleEvent = (file: string): WorkerEvent => ({
  type: 'console',
  taskId: null,
  stream: 'stdout',
  level: 'log',
  text: file,
  origin: null,
  t: 0,
})

const key = workerKeyOf({
  project: 'p',
  pool: 'inline',
  isolation: 'registry',
  environment: 'node',
  environmentOptions: {},
  execArgv: [],
})

const otherKey: WorkerKey = { ...key, environment: 'jsdom' }

const options = (
  maxWorkers: number,
  onLeak?: boolean,
  extra: Partial<PoolOptions> = {},
): PoolOptions => ({
  kind: 'inline',
  maxWorkers,
  recycle: onLeak === undefined ? {} : { onLeak },
  teardownTimeoutMs: 1000,
  startTimeoutMs: 1000,
  ...extra,
})

function deps(f: Fake, extra: Partial<PoolDeps> = {}): PoolDeps {
  return {
    transport: (_kind: PoolKind) => f.factory,
    init: (workerKey, workerId): WorkerInit => ({
      key: workerKey,
      workerId,
      isolation: 'registry',
      provided: {},
      config: undefined as never,
    }),
    methods: {
      readTimings: () => undefined,
    },
    ...extra,
  }
}

function request(file: string, extra: Partial<FileRequest> = {}): FileRequest {
  const job: FileJob = { file, fileId: `id:${file}` as TaskId, updateSnapshots: 'none' }
  return { key, job, onEvents: () => {}, ...extra }
}

/** Whether `promise` has settled, as of whenever `settled` is read: for a test that says it has not yet. */
function watch(promise: Promise<unknown>): { readonly settled: boolean } {
  const state = { settled: false }
  const done = (): void => {
    state.settled = true
  }
  void promise.then(done, done)
  return state
}

/**
 * Polls `condition` until it holds, for at most `timeoutMs`, and throws naming `what` if it never
 * does. For something that must happen: a fixed `sleep` can't tell a loaded runner that is slow
 * from a pool that is wrong, and a bound this generous only costs time when the pool is wrong.
 */
async function until(condition: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error(`${what} did not happen within ${timeoutMs} ms`)
    await sleep(5)
  }
}

/**
 * A simulated clock for the sizing tests: `now` and the pool's `timers` read it, a fake worker's
 * start and files take time on it, and `run` moves it from one due timer to the next, letting the
 * pool's own work settle in between, so a run of minutes of simulated time takes milliseconds.
 */
interface Sim {
  readonly now: () => number
  readonly timers: {
    readonly set: (callback: () => void, ms: number) => unknown
    readonly clear: (handle: unknown) => void
  }
  /** Resolves after `ms` of simulated time. */
  readonly sleep: (ms: number) => Promise<void>
  /** The timers still set (the pool's and the fake workers'). */
  readonly pending: () => number
  /** Moves the clock until `work` settles; throws when nothing is left to fire and it hasn't. */
  readonly run: <T>(work: Promise<T>) => Promise<T>
}

function simClock(): Sim {
  let now = 0
  let next = 0
  const due = new Map<number, { readonly at: number; readonly callback: () => void }>()
  const timers: Sim['timers'] = {
    set(callback, ms) {
      const id = ++next
      due.set(id, { at: now + Math.max(0, ms), callback })
      return id
    },
    clear(handle) {
      if (typeof handle === 'number') due.delete(handle)
    },
  }
  /** Lets the pool and the fake transports finish what they do without the clock moving. */
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 10; turn++) await new Promise((resolve) => setImmediate(resolve))
  }
  return {
    now: () => now,
    timers,
    sleep: (ms) => new Promise<void>((resolve) => void timers.set(resolve, ms)),
    pending: () => due.size,
    async run(work) {
      const state: { done: boolean; value?: unknown; error?: unknown; failed?: boolean } = {
        done: false,
      }
      work.then(
        (value) => Object.assign(state, { done: true, value }),
        (error: unknown) => Object.assign(state, { done: true, failed: true, error }),
      )
      for (;;) {
        await settle()
        if (state.done) break
        let first: [number, { readonly at: number; readonly callback: () => void }] | undefined
        for (const entry of due) if (first === undefined || entry[1].at < first[1].at) first = entry
        if (first === undefined) throw new Error(`stuck at ${now} ms: nothing left to fire`)
        due.delete(first[0])
        now = first[1].at
        first[1].callback()
      }
      if (state.failed === true) throw state.error
      return state.value as Awaited<typeof work>
    },
  }
}

/** Runs the files and closes the pool, returning each file's outcome. */
async function runAll(pool: Pool, files: readonly string[], workerKey: WorkerKey = key) {
  const outcomes = await Promise.all(
    files.map((file) => pool.run(request(file, { key: workerKey }))),
  )
  await pool.close()
  return outcomes
}

describe('defaultMaxWorkers', () => {
  it('is every core but one, and at least one', async () => {
    const { availableParallelism } = await import('node:os')
    assert.equal(defaultMaxWorkers(), Math.max(1, availableParallelism() - 1))
    assert.ok(defaultMaxWorkers() >= 1)
  })
})

describe('createPool', () => {
  it('starts a worker only when a file is waiting, and no more than the files need', async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(8), deps(f))
    assert.deepEqual(f.started, [])
    await runAll(pool, ['a'])
    assert.deepEqual(f.started, [1])
  })

  it('never has more than maxWorkers alive, and numbers workers from 1', async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(2), deps(f))
    const outcomes = await runAll(pool, ['a', 'b', 'c', 'd', 'e', 'f'])
    assert.ok(outcomes.every((o) => o.type === 'done'))
    assert.deepEqual(f.started, [1, 2])
    assert.ok(f.peak() <= 2)
    assert.equal(f.peak(), 2)
  })

  it('runs one file at a time on a worker and reuses an idle worker with the same key', async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(1), deps(f))
    await runAll(pool, ['a', 'b', 'c'])
    assert.deepEqual(f.started, [1])
    assert.deepEqual(f.ran.get(1), ['a', 'b', 'c'])
  })

  it('serves the files in the order they were requested', async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(1), deps(f))
    await runAll(pool, ['c', 'a', 'b'])
    assert.deepEqual(f.ran.get(1), ['c', 'a', 'b'])
  })

  it('reports the worker that took each file', async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(2), deps(f))
    const started: [string, number][] = []
    const files = ['a', 'b', 'c']
    await Promise.all(
      files.map((file) =>
        pool.run(request(file, { onStart: (workerId) => void started.push([file, workerId]) })),
      ),
    )
    await pool.close()
    assert.deepEqual(started, [
      ['a', 1],
      ['b', 2],
      ['c', 1],
    ])
  })

  it('gives a file with another key a worker of its own, stopping an idle one at the limit', async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(1), deps(f))
    const first = await pool.run(request('a'))
    const second = await pool.run(request('b', { key: otherKey }))
    await pool.close()
    assert.equal(first.type, 'done')
    assert.equal(second.type, 'done')
    assert.deepEqual(f.started, [1, 2])
    assert.deepEqual([...f.exited], [1, 2])
  })

  it('replaces a worker whose file left globals behind (recycle.onLeak)', async () => {
    const f = fake((file) => (file === 'leaky' ? 'leak' : 'ok'))
    const pool = createPool(options(1), deps(f))
    const leaky = await pool.run(request('leaky'))
    const next = await pool.run(request('after'))
    await pool.close()
    assert.equal(leaky.type === 'done' && leaky.workerId, 1)
    assert.equal(next.type === 'done' && next.workerId, 2)
    assert.deepEqual(f.started, [1, 2])
  })

  it('keeps a leaking worker when recycle.onLeak is off', async () => {
    const f = fake(() => 'leak')
    const pool = createPool(options(1, false), deps(f))
    await runAll(pool, ['a', 'b'])
    assert.deepEqual(f.started, [1])
  })

  it('charges a crash to the file that was running, and starts a new worker for the next', async () => {
    const f = fake((file) => (file === 'boom' ? 'crash' : 'ok'))
    const pool = createPool(options(1), deps(f))
    const crashed = await pool.run(request('boom'))
    const next = await pool.run(request('after'))
    await pool.close()
    assert.deepEqual(crashed, {
      type: 'crashed',
      workerId: 1,
      exit: { type: 'signal', signal: 'SIGSEGV', likelyOom: false },
    })
    assert.equal(next.type === 'done' && next.workerId, 2)
  })

  it('lets the other files of a crashed worker run on a replacement', async () => {
    const f = fake((file) => (file === 'boom' ? 'crash' : 'ok'))
    const pool = createPool(options(2), deps(f))
    const outcomes = await runAll(pool, ['a', 'boom', 'b', 'c', 'd'])
    assert.deepEqual(
      outcomes.map((o) => o.type),
      ['done', 'crashed', 'done', 'done', 'done'],
    )
  })

  it('fails the file a worker could not start for, and goes on', async () => {
    const f = fake(
      () => 'ok',
      (attempt) => attempt === 1,
    )
    const pool = createPool(options(1), deps(f))
    const first = await pool.run(request('a'))
    const second = await pool.run(request('b'))
    await pool.close()
    assert.equal(first.type, 'start-failed')
    assert.match(String((first as { error: Error }).error), /would not start/)
    assert.equal(second.type, 'done')
  })

  it('gives up after three failed starts in a row: every file left gets the third error', async () => {
    let attempts = 0
    const f = fake(
      () => 'ok',
      () => {
        attempts++
        return true
      },
    )
    const pool = createPool(options(1), deps(f))
    const outcomes = await Promise.all(
      ['a', 'b', 'c', 'd', 'e'].map((file) => pool.run(request(file))),
    )
    await pool.close()
    assert.equal(attempts, 3)
    assert.ok(outcomes.every((o) => o.type === 'start-failed'))
    const errors = outcomes.map((o) => (o as { error: Error }).error.message)
    assert.deepEqual(errors.slice(2), Array(3).fill(errors[2]))
    // Each outcome names the worker whose failed start its error is: a file’s own, or, for the
    // files left when the pool gave up, the last one.
    assert.deepEqual(
      outcomes.map((o) => (o.type === 'start-failed' ? o.workerId : undefined)),
      [1, 2, 3, 3, 3],
    )
  })

  it('fails only the files whose own start failed while a healthy worker exists: three failures, then a start that works', async () => {
    const f = fake(
      () => 'ok',
      (attempt) => attempt <= 3,
    )
    const pool = createPool(options(4), deps(f))
    const files = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
    const outcomes = await runAll(pool, files)
    assert.deepEqual(
      outcomes.map((o) => o.type),
      ['start-failed', 'start-failed', 'start-failed', 'done', 'done', 'done', 'done', 'done'],
      'the three files the failed spawns were for fail (they are not retried); every other file runs',
    )
    assert.deepEqual(
      outcomes.slice(0, 3).map((o) => (o.type === 'start-failed' ? o.workerId : undefined)),
      [1, 2, 3],
    )
    const ran = [...f.ran.values()].flat().sort()
    assert.deepEqual(ran, ['d', 'e', 'f', 'g', 'h'])
  })

  it('counts start failures per worker key: a project that cannot start does not fail another project', async () => {
    const badKey: WorkerKey = { ...key, project: 'bad' }
    const f = fake(
      () => 'ok',
      (_attempt, init) => init.key.project === 'bad',
    )
    const pool = createPool(options(1), deps(f))
    const outcomes = await Promise.all([
      ...['b1', 'b2', 'b3', 'b4'].map((file) => pool.run(request(file, { key: badKey }))),
      ...['g1', 'g2', 'g3'].map((file) => pool.run(request(file))),
    ])
    await pool.close()
    assert.deepEqual(
      outcomes.map((o) => o.type),
      [...Array(4).fill('start-failed'), ...Array(3).fill('done')],
    )
    assert.deepEqual([...f.ran.values()].flat().sort(), ['g1', 'g2', 'g3'])
  })

  it('does not give up while a worker is alive: files wait for it even after three failed starts in a row', async () => {
    // Worker 1 starts; every later start fails. By the third failure the limit is reached, but
    // worker 1 is busy, so `e` waits for it instead of failing.
    let attempts = 0
    const f = fake(
      () => 'ok',
      (attempt) => {
        attempts = attempt
        return attempt >= 2
      },
    )
    const pool = createPool(options(2), deps(f))
    const outcomes = await runAll(pool, ['a', 'b', 'c', 'd', 'e'])
    assert.deepEqual(
      outcomes.map((o) => o.type),
      ['done', 'start-failed', 'start-failed', 'start-failed', 'done'],
    )
    assert.deepEqual(f.ran.get(1), ['a', 'e'])
    assert.equal(attempts, 4, 'no start was attempted after the limit')
  })

  it('does not give up while a worker is still starting: the last file waits, then gets the error of the start that ended it', async () => {
    const gate = Promise.withResolvers<void>()
    let attempts = 0
    const f = fake(() => 'ok')
    const pool = createPool(
      options(2),
      deps(f, {
        transport: () => ({
          kind: 'inline',
          create: async () => {
            const attempt = ++attempts
            if (attempt === 1) {
              await gate.promise
              throw new Error('the slow start failed too')
            }
            throw new Error(`start ${attempt} failed`)
          },
        }),
      }),
    )
    const outcomes = Promise.all(['a', 'b', 'c', 'd', 'e'].map((file) => pool.run(request(file))))
    // Starts 2, 3 and 4 fail at once; the first, slow one is still starting.
    const state = watch(outcomes)
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve))
    assert.equal(state.settled, false, 'e waits: a worker is still starting')
    gate.resolve()
    const results = await outcomes
    await pool.close()
    assert.equal(attempts, 4, 'no start was attempted after the limit')
    assert.deepEqual(
      results.map((o) => o.type),
      Array(5).fill('start-failed'),
    )
    const last = results[4]
    assert.ok(last?.type === 'start-failed')
    assert.match(String(last.error), /the slow start failed too/)
    assert.equal(last.workerId, 1)
  })

  it('counts only failures in a row: a worker that starts resets the count', async () => {
    const f = fake(
      // Every file leaks, so each one needs a new worker.
      () => 'leak',
      (attempt) => attempt === 1 || attempt === 2 || attempt === 4 || attempt === 5,
    )
    const pool = createPool(options(1), deps(f))
    const outcomes: string[] = []
    for (const file of ['a', 'b', 'c', 'd', 'e', 'g'])
      outcomes.push((await pool.run(request(file))).type)
    await pool.close()
    assert.deepEqual(outcomes, [
      'start-failed',
      'start-failed',
      'done',
      'start-failed',
      'start-failed',
      'done',
    ])
  })

  it('hands each pack of a file to that file’s onEvents', async () => {
    const f = fake((file) => (file === 'noisy' ? 'late-console' : 'ok'))
    const seen: string[] = []
    const pool = createPool(options(1), deps(f))
    await pool.run(
      request('noisy', { onEvents: (events) => void seen.push(`noisy:${events.length}`) }),
    )
    await pool.run(
      request('quiet', { onEvents: (events) => void seen.push(`quiet:${events.length}`) }),
    )
    await pool.close()
    assert.deepEqual(seen, ['noisy:1'])
  })

  it('hands what a worker sends while it runs no file to onIdleEvents, with its id', async () => {
    const f = fake(() => 'idle-console')
    const idle: [number, number][] = []
    const seen: number[] = []
    const pool = createPool(
      options(1),
      deps(f, { onIdleEvents: (workerId, events) => void idle.push([workerId, events.length]) }),
    )
    await pool.run(request('a', { onEvents: (events) => void seen.push(events.length) }))
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    await pool.close()
    assert.deepEqual(seen, [])
    assert.deepEqual(idle, [[1, 1]])
  })

  it('stops every worker on close and waits for each exit', async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(3), deps(f))
    await Promise.all(['a', 'b', 'c'].map((file) => pool.run(request(file))))
    assert.equal(f.exited.size, 0)
    await pool.close()
    assert.deepEqual([...f.exited].sort(), [1, 2, 3])
    await pool.close()
  })

  it('aborts: waiting files are not run, a running file’s worker is killed, nothing is left', async () => {
    const f = fake((file) => (file === 'stuck' ? 'hang' : 'ok'))
    const controller = new AbortController()
    const pool = createPool(options(1), deps(f, { signal: controller.signal }))
    const running = pool.run(request('stuck'))
    const waiting = pool.run(request('later'))
    await new Promise((resolve) => setImmediate(resolve))
    controller.abort()
    assert.deepEqual(await running, { type: 'aborted' })
    assert.deepEqual(await waiting, { type: 'aborted' })
    await pool.close()
    assert.deepEqual([...f.exited], [1])
    assert.deepEqual(f.ran.get(1), ['stuck'])
    assert.deepEqual(await pool.run(request('too-late')), { type: 'aborted' })
  })

  it('does not count a worker that was killed while starting, after an abort, as a start failure', async () => {
    const gate = Promise.withResolvers<void>()
    const f = fake(() => 'ok')
    const controller = new AbortController()
    const pool = createPool(
      options(1),
      deps(f, {
        signal: controller.signal,
        transport: () => ({
          kind: 'inline',
          create: async () => {
            await gate.promise
            throw new Error('killed while starting')
          },
        }),
      }),
    )
    const running = pool.run(request('a'))
    controller.abort()
    gate.resolve()
    assert.deepEqual(await running, { type: 'aborted' })
    await pool.close()
  })

  it('kills a worker that is still starting when the signal aborts, without waiting for it', async () => {
    const f = fake(
      () => 'ok',
      () => false,
      { createMs: 5000 },
    )
    const controller = new AbortController()
    const pool = createPool(options(1), deps(f, { signal: controller.signal }))
    const started = performance.now()
    const running = pool.run(request('a'))
    setTimeout(() => controller.abort(), 30)
    assert.deepEqual(await running, { type: 'aborted' })
    await pool.close()
    assert.ok(performance.now() - started < 2000)
  })

  it('reports a worker that ends badly while told to stop, as ORCH_WORKER_EXITED', async () => {
    const stopExit: WorkerExit = { type: 'signal', signal: 'SIGSEGV', likelyOom: false }
    const f = fake(
      () => 'ok',
      () => false,
      { stopExit },
    )
    const errors: unknown[] = []
    const pool = createPool(options(1), deps(f, { onError: (error) => void errors.push(error) }))
    const outcome = await pool.run(request('a'))
    assert.equal(outcome.type, 'done')
    await pool.close()
    assert.equal(errors.length, 1)
    assert.equal((errors[0] as { code?: string }).code, 'ORCH_WORKER_EXITED')
    // The exit is plain data, so it rides as a field of its own: a `cause` is printed as an error.
    assert.equal((errors[0] as { cause?: unknown }).cause, undefined)
    assert.deepEqual((errors[0] as { exit?: unknown }).exit, stopExit)
  })

  it('reports nothing for a worker that stops cleanly or that the pool killed', async () => {
    const f = fake((file) => (file === 'stuck' ? 'hang' : 'ok'))
    const errors: unknown[] = []
    const controller = new AbortController()
    const pool = createPool(
      options(2),
      deps(f, { signal: controller.signal, onError: (error) => void errors.push(error) }),
    )
    await pool.run(request('a'))
    const stuck = pool.run(request('stuck'))
    await new Promise((resolve) => setImmediate(resolve))
    controller.abort()
    await stuck
    await pool.close()
    assert.deepEqual(errors, [])
  })

  // A signal sent to the whole process group (what a task runner does to cancel) reaches the
  // workers as it reaches the coordinator, so a worker can be heard dying of it before the run is
  // told: that is part of the cancellation, not a lost worker or a crashed file.
  describe('a signal sent to the whole process group', () => {
    const sigint: WorkerExit = { type: 'signal', signal: 'SIGINT', likelyOom: false }

    it('is no error of the run for an idle worker that dies of it before the run hears it', async () => {
      const f = fake(() => 'ok')
      const errors: unknown[] = []
      const controller = new AbortController()
      const pool = createPool(
        options(1),
        deps(f, { signal: controller.signal, onError: (error) => void errors.push(error) }),
      )
      await pool.run(request('a'))
      const [worker] = f.started
      assert.ok(worker !== undefined)
      f.end(worker, sigint)
      await sleep(20)
      controller.abort('SIGINT')
      await pool.close()
      assert.deepEqual(errors, [])
    })

    it('is no crash of the file a worker was running when it dies of it before the run hears it', async () => {
      const f = fake(() => 'hang')
      const controller = new AbortController()
      const pool = createPool(options(1), deps(f, { signal: controller.signal }))
      const running = pool.run(request('a'))
      await until(() => f.jobs.length === 1, 'the worker to take the file')
      f.end(f.jobs[0]?.workerId ?? -1, sigint)
      await sleep(20)
      controller.abort('SIGINT')
      assert.deepEqual(await running, { type: 'aborted' })
      await pool.close()
    })

    it('is still reported when the run is never cancelled: a worker lost to a signal from outside', async () => {
      const f = fake((file) => (file === 'stuck' ? 'hang' : 'ok'))
      const errors: unknown[] = []
      const pool = createPool(options(2), deps(f, { onError: (error) => void errors.push(error) }))
      const stuck = pool.run(request('stuck'))
      await pool.run(request('a'))
      await until(() => f.jobs.length === 2, 'a worker to take each file')
      assert.equal(f.started.length, 2)
      for (const worker of f.started) f.end(worker, sigint)
      const outcome = await stuck
      assert.equal(outcome.type, 'crashed')
      await until(() => errors.length === 1, 'the idle worker’s exit to be reported')
      assert.equal((errors[0] as { code?: string }).code, 'ORCH_WORKER_EXITED')
      await pool.close()
    })
  })

  it('starts no worker for a pool that is already aborted', async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(2), deps(f, { signal: AbortSignal.abort() }))
    assert.deepEqual(await pool.run(request('a')), { type: 'aborted' })
    await pool.close()
    assert.deepEqual(f.started, [])
  })

  it('treats a request that throws from onEvents as the file failing, and replaces the worker', async () => {
    const f = fake((file) => (file === 'noisy' ? 'late-console' : 'ok'))
    const pool = createPool(options(1), deps(f))
    const bad = await pool.run(
      request('noisy', {
        onEvents: () => {
          throw new Error('reporter bug')
        },
      }),
    )
    const next = await pool.run(request('after'))
    await pool.close()
    assert.equal(bad.type, 'failed')
    assert.equal(next.type === 'done' && next.workerId, 2)
  })

  it('tells the error callback a lost worker from any other error', async () => {
    const stopExit: WorkerExit = { type: 'signal', signal: 'SIGSEGV', likelyOom: false }
    const f = fake(
      () => 'idle-console',
      () => false,
      { stopExit },
    )
    const kinds: string[] = []
    const pool = createPool(
      options(1),
      deps(f, {
        onIdleEvents: () => {
          throw new Error('the bus failed')
        },
        onError: (_error, kind) => void kinds.push(kind),
      }),
    )
    await pool.run(request('late'))
    await sleep(20)
    await pool.close()
    assert.deepEqual(kinds.toSorted(), ['other', 'worker-lost'])
  })

  it('gives the start-failed outcome the exit its error carries', async () => {
    const exit: WorkerExit = { type: 'exit', code: 3 }
    const f = fake(() => 'ok')
    const create = f.factory.create
    let first = true
    const factory: TransportFactory = {
      ...f.factory,
      create: async (init, signal) => {
        if (first) {
          first = false
          throw new OrchestratorError('ORCH_WORKER_EXITED', 'gone before ready', { exit })
        }
        return await create(init, signal)
      },
    }
    const pool = createPool(options(1), deps({ ...f, factory }))
    const [lost, fine] = [await pool.run(request('a')), await pool.run(request('b'))]
    await pool.close()
    assert.ok(lost.type === 'start-failed')
    assert.deepEqual(lost.exit, exit)
    assert.ok(fine.type === 'done')
  })

  it("never starts more workers than the transport's own maxWorkers", async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(4), deps({ ...f, factory: { ...f.factory, maxWorkers: 1 } }))
    const outcomes = await runAll(pool, ['a', 'b', 'c'])
    assert.ok(outcomes.every((o) => o.type === 'done'))
    assert.deepEqual(f.started, [1])
    assert.equal(f.peak(), 1)
  })

  it('keeps an idle worker until it is drained, then stops it at once, before close', async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(2), deps(f))
    await pool.run(request('a'))
    await sleep(20)
    assert.deepEqual([...f.exited], [], 'an idle worker waits for a next file')
    pool.drain()
    await until(() => f.exited.size > 0, 'the drained worker to stop')
    assert.deepEqual([...f.exited], [1])
    await pool.close()
  })

  it('stops each worker after its last file once drained, while other files still run', async () => {
    const f = fake((file) => (file === 'slow' ? 'hang' : 'ok'))
    const pool = createPool(options(2), deps(f))
    const slow = pool.run(request('slow'))
    const quick = pool.run(request('b'))
    pool.drain()
    await quick
    await until(() => f.exited.size > 0, 'the worker with nothing left to do to stop')
    assert.deepEqual([...f.exited], [2], 'the worker with nothing left to do is gone')
    const closed = pool.close()
    assert.deepEqual(await slow, { type: 'aborted' })
    await closed
  })

  it('runs every waiting file before stopping the workers it drained', async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(1), deps(f))
    const outcomes = await Promise.all(['a', 'b', 'c'].map((file) => pool.run(request(file))))
    pool.drain()
    await pool.close()
    assert.ok(outcomes.every((o) => o.type === 'done'))
    assert.deepEqual(f.ran.get(1), ['a', 'b', 'c'])
    assert.deepEqual([...f.exited], [1])
  })

  it('refuses a recycle limit or a deadline that makes no sense, with ORCH_BAD_OPTION', () => {
    const f = fake(() => 'ok')
    const bad: readonly Partial<PoolOptions>[] = [
      { recycle: { maxFilesPerWorker: 0 } },
      { recycle: { maxFilesPerWorker: 1.5 } },
      { recycle: { memoryLimitBytes: -1 } },
      { recycle: { memoryLimitBytes: Number.NaN } },
      { fileTimeoutMs: 0 },
      { fileTimeoutMs: Number.POSITIVE_INFINITY },
    ]
    for (const extra of bad) {
      assert.throws(() => createPool({ ...options(1), ...extra }, deps(f)), {
        code: 'ORCH_BAD_OPTION',
      })
    }
    // Infinity switches the memory check off; 0 is "after every file".
    createPool({ ...options(1), recycle: { memoryLimitBytes: Number.POSITIVE_INFINITY } }, deps(f))
    createPool({ ...options(1), recycle: { memoryLimitBytes: 0 } }, deps(f))
  })
})

describe('sizing the pool to the work (D301)', () => {
  /** `count` file names, `f1` to `f<count>`. */
  const files = (count: number): string[] => Array.from({ length: count }, (_, i) => `f${i + 1}`)

  /** A pool on `sim` whose workers take `startMs` to start and `fileMs` per file. */
  function simPool(
    sim: Sim,
    maxWorkers: number,
    work: { readonly startMs: number; readonly fileMs: (file: string, first: boolean) => number },
    sizing: PoolDeps['sizing'] | 'none' = {},
    poolExtra: Partial<PoolOptions> = {},
  ): { readonly pool: Pool; readonly f: Fake } {
    const f = fake(() => 'ok', undefined, { sim, ...work })
    const pool = createPool(
      options(maxWorkers, undefined, poolExtra),
      deps(f, sizing === 'none' ? {} : { sizing: { now: sim.now, timers: sim.timers, ...sizing } }),
    )
    return { pool, f }
  }

  /** Runs `names` (each with its `expectedMs`, when given) on `sim`; resolves the simulated wall. */
  async function wall(
    sim: Sim,
    pool: Pool,
    names: readonly string[],
    expectedMs?: (file: string) => number,
  ): Promise<number> {
    const outcomes = await sim.run(
      Promise.all(
        names.map((file) =>
          pool.run(request(file, expectedMs === undefined ? {} : { expectedMs: expectedMs(file) })),
        ),
      ),
    )
    assert.ok(outcomes.every((o) => o.type === 'done'))
    const at = sim.now()
    await pool.close()
    return at
  }

  it('with a planned count starts that many workers and no more, however many files wait', async () => {
    const sim = simClock()
    const { pool, f } = simPool(sim, 8, { startMs: 300, fileMs: () => 10 }, { planned: () => 3 })
    await wall(sim, pool, files(20))
    assert.equal(f.started.length, 3)
    assert.equal(f.peak(), 3)
  })

  it('keeps maxWorkers as the cap over a planned count above it', async () => {
    const sim = simClock()
    const { pool, f } = simPool(sim, 4, { startMs: 300, fileMs: () => 10 }, { planned: () => 10 })
    await wall(sim, pool, files(20))
    assert.equal(f.started.length, 4)
  })

  it('starts one worker for a planned count below 1: a waiting file always gets a worker', async () => {
    const sim = simClock()
    const { pool, f } = simPool(sim, 8, { startMs: 300, fileMs: () => 10 }, { planned: () => 0 })
    await wall(sim, pool, files(5))
    assert.deepEqual(f.started, [1])
  })

  it('plans each worker key on its own, within the shared cap', async () => {
    const sim = simClock()
    const planned = (keyId: string): number => (keyId === workerKeyId(otherKey) ? 3 : 1)
    const { pool, f } = simPool(sim, 8, { startMs: 300, fileMs: () => 10 }, { planned })
    const outcomes = await sim.run(
      Promise.all([
        ...files(10).map((file) => pool.run(request(file))),
        ...files(10).map((file) => pool.run(request(`other-${file}`, { key: otherKey }))),
      ]),
    )
    assert.ok(outcomes.every((o) => o.type === 'done'))
    await pool.close()
    const keyOf = new Map(f.inits.map((init) => [init.workerId, workerKeyId(init.key)]))
    const startedFor = (k: WorkerKey): number =>
      f.started.filter((id) => keyOf.get(id) === workerKeyId(k)).length
    assert.equal(startedFor(key), 1)
    assert.equal(startedFor(otherKey), 3)
  })

  it('starts the cap at once with no planned count, not 2 and then more', async () => {
    const sim = simClock()
    const { pool, f } = simPool(sim, 8, { startMs: 1000, fileMs: () => 10 })
    await wall(sim, pool, files(20))
    assert.deepEqual(f.started, [1, 2, 3, 4, 5, 6, 7, 8])
    assert.equal(f.peak(), 8)
  })

  it('starts one worker per file when fewer files than the cap wait with no planned count', async () => {
    const sim = simClock()
    const three = simPool(sim, 8, { startMs: 1000, fileMs: () => 10 })
    await wall(sim, three.pool, files(3))
    assert.deepEqual(three.f.started, [1, 2, 3])
    const sim1 = simClock()
    const one = simPool(sim1, 8, { startMs: 1000, fileMs: () => 10 })
    await wall(sim1, one.pool, files(1))
    assert.deepEqual(one.f.started, [1])
  })

  it('a session’s run with no planned count starts two workers, not the cap', async () => {
    const sim = simClock()
    const { pool, f } = simPool(sim, 9, { startMs: 1000, fileMs: () => 10 }, { ramp: true })
    await wall(sim, pool, files(9))
    assert.deepEqual(f.started, [1, 2])
  })

  it('leaves a worker for a key with files waiting and none alive, however long the first key’s queue', async () => {
    const sim = simClock()
    const { pool, f } = simPool(sim, 8, { startMs: 300, fileMs: () => 60_000 })
    const queued = [
      ...files(20).map((file) => pool.run(request(file))),
      ...files(5).map((file) => pool.run(request(`other-${file}`, { key: otherKey }))),
    ]
    await sim.run(sim.sleep(500))
    const keyOf = new Map(f.inits.map((init) => [init.workerId, workerKeyId(init.key)]))
    const startedFor = (k: WorkerKey): number =>
      f.started.filter((id) => keyOf.get(id) === workerKeyId(k)).length
    assert.equal(startedFor(key), 7)
    assert.equal(startedFor(otherKey), 1)
    await pool.close()
    await Promise.all(queued)
  })

  it('caps the ramp at maxWorkers', async () => {
    const sim = simClock()
    const { pool, f } = simPool(sim, 3, { startMs: 1, fileMs: () => 100 })
    await wall(sim, pool, files(40))
    assert.equal(f.started.length, 3)
    assert.equal(f.peak(), 3)
  })

  it('never leaves a file waiting: a key whose workers all retire gets a new one, however costly', async () => {
    const sim = simClock()
    const { pool, f } = simPool(
      sim,
      8,
      { startMs: 1_000_000, fileMs: () => 1 },
      {},
      { recycle: { maxFilesPerWorker: 1 } },
    )
    await wall(sim, pool, files(6))
    assert.equal(f.started.length, 6)
  })

  it('a session’s ramp over long files ends within 10% of starting maxWorkers at once', async () => {
    const work = { startMs: 300, fileMs: () => 60_000 }
    const eagerSim = simClock()
    const eager = simPool(eagerSim, 7, work, 'none')
    const best = await wall(eagerSim, eager.pool, files(14))
    const sim = simClock()
    const ramp = simPool(sim, 7, work, { ramp: true })
    const took = await wall(sim, ramp.pool, files(14))
    assert.ok(took <= best * 1.1, `the ramp took ${took} ms, starting 7 at once ${best} ms`)
  })

  it('a session’s ramp over long files then many short ones ends within 10% of starting maxWorkers at once', async () => {
    const names = [...files(5).map((n) => `long-${n}`), ...files(200).map((n) => `short-${n}`)]
    const work = {
      startMs: 300,
      fileMs: (file: string) => (file.startsWith('long-') ? 60_000 : 100),
    }
    const eagerSim = simClock()
    const best = await wall(eagerSim, simPool(eagerSim, 7, work, 'none').pool, names)
    const sim = simClock()
    const took = await wall(sim, simPool(sim, 7, work, { ramp: true }).pool, names)
    assert.ok(took <= best * 1.1, `the ramp took ${took} ms, starting 7 at once ${best} ms`)
  })

  it('grows past the plan when files run far longer than their history said', async () => {
    const sim = simClock()
    const { pool, f } = simPool(
      sim,
      4,
      { startMs: 300, fileMs: () => 10_000 },
      { planned: () => 1, startCost: () => ({ readyMs: 300 }) },
    )
    await wall(sim, pool, files(20), () => 100)
    assert.ok(f.started.length > 1, `${f.started.length} workers for files 100x their history`)
    assert.ok(f.peak() <= 4)
  })

  it('leaves none of its re-check timers behind once closed, or once aborted', async () => {
    /** `sim`'s timers, noting which the pool holds now. */
    const tracked = (sim: Sim): { readonly timers: Sim['timers']; readonly held: Set<unknown> } => {
      const held = new Set<unknown>()
      return {
        held,
        timers: {
          set(callback, ms) {
            const handle = sim.timers.set(() => {
              held.delete(handle)
              callback()
            }, ms)
            held.add(handle)
            return handle
          },
          clear(handle) {
            held.delete(handle)
            sim.timers.clear(handle)
          },
        },
      }
    }
    for (const end of ['close', 'abort'] as const) {
      const sim = simClock()
      const own = tracked(sim)
      const controller = new AbortController()
      const f = fake(() => 'ok', undefined, { sim, startMs: 300, fileMs: () => 60_000 })
      const pool = createPool(
        options(4),
        deps(f, {
          signal: controller.signal,
          sizing: { now: sim.now, timers: own.timers, planned: () => 2 },
        }),
      )
      const queued = files(12).map((file) => pool.run(request(file)))
      // Into the run: two planned workers ready at 300 ms and busy on long files, the pool holding with a
      // re-check set for when both have been busy longer than the start cost.
      await sim.run(sim.sleep(450))
      assert.ok(own.held.size > 0, `${end}: the ramp set a re-check`)
      if (end === 'abort') controller.abort()
      const closed = end === 'close' ? pool.close() : Promise.resolve()
      await sim.run(Promise.all(queued))
      assert.equal(own.held.size, 0, `${end}: no re-check left`)
      await sim.run(closed.then(() => pool.close()))
    }
  })

  it('reports a start cost once per worker, when its first file is done', async () => {
    const sim = simClock()
    const costs: { sample: StartCostSample; file: string }[] = []
    const { pool } = simPool(
      sim,
      1,
      { startMs: 100, fileMs: () => 50 },
      { onStartCost: (sample, req) => costs.push({ sample, file: req.job.file }) },
    )
    await sim.run(
      Promise.all([
        pool.run(request('a', { expectedMs: 10, warmMs: 10, measuredMs: () => 50 })),
        pool.run(request('b', { expectedMs: 10, warmMs: 10, measuredMs: () => 50 })),
      ]),
    )
    await pool.close()
    assert.deepEqual(costs, [{ sample: { readyMs: 100, coldMs: 40 }, file: 'a' }])
  })

  it("a worker's cold start is its first file over that file's own warm time, not over its last duration", async () => {
    const sim = simClock()
    const samples: StartCostSample[] = []
    const { pool } = simPool(
      sim,
      1,
      { startMs: 100, fileMs: (_file, first) => (first ? 740 : 40) },
      { onStartCost: (sample) => samples.push(sample) },
    )
    await sim.run(pool.run(request('a', { expectedMs: 740, warmMs: 40, measuredMs: () => 740 })))
    await pool.close()
    assert.deepEqual(samples, [{ readyMs: 100, coldMs: 700 }])
  })

  it('adds no cold start for a first file with no warm time, however far past its history', async () => {
    const sim = simClock()
    const samples: StartCostSample[] = []
    const { pool } = simPool(
      sim,
      1,
      { startMs: 100, fileMs: () => 706 },
      { onStartCost: (sample) => samples.push(sample) },
    )
    await sim.run(pool.run(request('a', { expectedMs: 6, measuredMs: () => 706 })))
    await pool.close()
    assert.deepEqual(samples, [{ readyMs: 100 }])
  })

  /** Six long files and a hundred and fifty short ones under a cold start of 700 ms, a cap of 8. */
  function longFilesScenario(): ModelScenario {
    const long: ModelFile[] = [8000, 6000, 5000, 4000, 3000, 2500].map((warmMs, index) => ({
      path: `long${index}.test.ts`,
      keyId: 'k2',
      warmMs,
      sizeBytes: warmMs * 40,
    }))
    return {
      keys: [{ keyId: 'k2', readyMs: 150, coldMs: 700 }],
      files: [...long, ...shortFiles('k2', 'b', 150, 302, 20, 2, 120)],
      maxWorkers: 8,
    }
  }

  /**
   * The model's scenario (default: (a)) after `runsBefore` runs: that next run's history, start cost, order and
   * plan, fed to the real pool over fake workers that take the model's times. Returns the model's
   * spawn times and wall and the pool's.
   */
  async function replay(
    runsBefore: number,
    scenario: ModelScenario = coldStartScenario(),
  ): Promise<{
    readonly model: { readonly spawns: readonly number[]; readonly wall: number }
    readonly pool: { readonly spawns: readonly number[]; readonly wall: number }
  }> {
    const modelKey = scenario.keys[0] as ModelKey
    const state = emptyState()
    const run: ModelRun = {
      rules: 'paired',
      keys: scenario.keys,
      files: scenario.files,
      maxWorkers: scenario.maxWorkers,
      overheadMs: 1,
    }
    for (let before = 0; before < runsBefore; before++) runModel(state, run)
    const before = cloneState(state)
    const modelled = runModel(state, run)
    const warmOf = new Map(scenario.files.map((file) => [file.path, file.warmMs]))
    const coreMs = (file: string, first: boolean): number =>
      (warmOf.get(file) ?? 0) + (first ? modelKey.coldMs : 0)
    const sim = simClock()
    const firstOf = new Map<string, boolean>()
    const f = fake(() => 'ok', undefined, {
      sim,
      startMs: modelKey.readyMs,
      fileMs: (file, first) => {
        firstOf.set(file, first)
        return coreMs(file, first) + 1
      },
    })
    const spawnedAt: number[] = []
    const base = deps(f)
    const recorded = recordedOf(before, modelKey.keyId)
    const planned = modelled.plan.get(modelKey.keyId)
    const pool = createPool(options(scenario.maxWorkers), {
      ...base,
      init: (workerKey, workerId, project) => {
        spawnedAt.push(sim.now())
        return base.init(workerKey, workerId, project)
      },
      sizing: {
        now: sim.now,
        timers: sim.timers,
        planned: () => planned,
        startCost: () => recorded,
      },
    })
    const outcomes = modelled.order.map((path) => {
      const history = before.history.get(path)
      const expectedMs = predictedTime(history, undefined, firstFileCostMs(recorded))
      return pool.run(
        request(path, {
          ...(expectedMs === undefined ? {} : { expectedMs }),
          ...(history?.warmMs === undefined ? {} : { warmMs: history.warmMs }),
          measuredMs: () => coreMs(path, firstOf.get(path) === true),
        }),
      )
    })
    pool.drain()
    const done = await sim.run(Promise.all(outcomes))
    assert.ok(done.every((o) => o.type === 'done'))
    const wallMs = sim.now()
    await pool.close()
    return {
      model: { spawns: modelled.spawns.map((spawn) => spawn.at), wall: modelled.wall },
      pool: { spawns: spawnedAt, wall: wallMs },
    }
  }

  it("the real pool on the simulated clock keeps the model's schedule: every worker at once", async () => {
    // The third warm run: every planned worker starts at once.
    const { model, pool } = await replay(3)
    assert.deepEqual(pool.spawns, model.spawns)
    assert.ok(
      Math.abs(pool.wall - model.wall) <= 1,
      `the pool's wall ${pool.wall} ms, the model's ${model.wall} ms`,
    )
  })

  it("the real pool on the simulated clock keeps the model's schedule: workers added by growth", async () => {
    // Long files and a cold start, on the second warm run: the plan's workers at once, then growth.
    const { model, pool } = await replay(2, longFilesScenario())
    assert.ok(
      model.spawns.some((at) => at > 0),
      `growth fired in the model: ${model.spawns.join(',')}`,
    )
    assert.deepEqual(pool.spawns, model.spawns)
    assert.ok(
      Math.abs(pool.wall - model.wall) <= 1,
      `the pool's wall ${pool.wall} ms, the model's ${model.wall} ms`,
    )
  })

  it('pairs nothing for a first file that did not run whole and pass', async () => {
    const sim = simClock()
    const samples: StartCostSample[] = []
    const { pool } = simPool(
      sim,
      1,
      { startMs: 100, fileMs: () => 706 },
      { onStartCost: (sample) => samples.push(sample) },
    )
    await sim.run(pool.run(request('a', { warmMs: 6, measuredMs: () => undefined })))
    await pool.close()
    assert.deepEqual(samples, [{ readyMs: 100 }])
  })

  it("marks a worker's first file `first` on every pool, inline too", async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(1), deps(f))
    const outcomes = await runAll(pool, ['a', 'b'])
    assert.equal(outcomes[0]?.type === 'done' && outcomes[0].first, true)
    assert.equal(outcomes[1]?.type === 'done' && outcomes[1].first, undefined)
  })

  it("a pool kept across runs reports a first file's sample before that run's files resolve", async () => {
    const sim = simClock()
    const samples: StartCostSample[] = []
    const { pool } = simPool(
      sim,
      1,
      { startMs: 100, fileMs: (_file, first) => (first ? 740 : 40) },
      { onStartCost: (sample) => samples.push(sample) },
    )
    const paired = (file: string): FileRequest =>
      request(file, { expectedMs: 40, warmMs: 40, measuredMs: () => 740 })
    // One run: its worker's first file gives the sample by the time that file resolves.
    await sim.run(pool.run(paired('a')))
    assert.deepEqual(samples, [{ readyMs: 100, coldMs: 700 }])
    // The next run on the same pool: a worker it keeps gives none, and a new one gives its own.
    await sim.run(pool.run(paired('b')))
    assert.equal(samples.length, 1)
    await sim.run(pool.retire(() => true))
    await sim.run(pool.run(paired('c')))
    assert.deepEqual(samples, [
      { readyMs: 100, coldMs: 700 },
      { readyMs: 100, coldMs: 700 },
    ])
    await pool.close()
  })

  it('sizes nothing and reports nothing for workers that share the process', async () => {
    const sim = simClock()
    const f = fake(() => 'ok', undefined, { sim, startMs: 100, sharesProcess: true })
    const costs: StartCostSample[] = []
    const pool = createPool(
      options(1),
      deps(f, {
        sizing: {
          now: sim.now,
          timers: sim.timers,
          planned: () => 1,
          onStartCost: (sample) => costs.push(sample),
        },
      }),
    )
    await wall(sim, pool, ['a', 'b'])
    assert.deepEqual(costs, [])
  })
})

describe('recycling (T9.5)', () => {
  it('replaces a worker every maxFilesPerWorker files', async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(1, undefined, { recycle: { maxFilesPerWorker: 3 } }), deps(f))
    const files = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    const outcomes = await runAll(pool, files)
    assert.ok(outcomes.every((o) => o.type === 'done'))
    assert.deepEqual(
      outcomes.map((o) => o.type === 'done' && o.workerId),
      [1, 1, 1, 2, 2, 2, 3],
      'a fresh worker every 3 files',
    )
    assert.deepEqual(f.ran.get(1), ['a', 'b', 'c'])
    assert.deepEqual(f.ran.get(2), ['d', 'e', 'f'])
    assert.deepEqual([...f.exited].sort(), [1, 2, 3], 'each retired worker has exited')
  })

  it('counts files per worker, not per pool', async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(2, undefined, { recycle: { maxFilesPerWorker: 2 } }), deps(f))
    const outcomes = await runAll(pool, ['a', 'b', 'c', 'd', 'e', 'f'])
    assert.ok(outcomes.every((o) => o.type === 'done'))
    for (const files of f.ran.values()) assert.ok(files.length <= 2, files.join())
  })

  it('replaces a worker whose file left it over memoryLimitBytes, and keeps one under it', async () => {
    const f = fake((file) => (file.startsWith('big') ? 'big' : 'ok'))
    const pool = createPool(options(1, undefined, { recycle: { memoryLimitBytes: 5000 } }), deps(f))
    const outcomes = await runAll(pool, ['a', 'big-1', 'b', 'c', 'big-2', 'd'])
    assert.deepEqual(
      outcomes.map((o) => o.type === 'done' && o.workerId),
      [1, 1, 2, 2, 2, 3],
      'a worker is replaced after the file that took it over the limit, not before',
    )
    assert.deepEqual(f.ran.get(1), ['a', 'big-1'])
    assert.deepEqual(f.ran.get(2), ['b', 'c', 'big-2'])
  })

  it('replaces the worker after every file when the limit is 0 (Jest: workerIdleMemoryLimit 0)', async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(1, undefined, { recycle: { memoryLimitBytes: 0 } }), deps(f))
    const outcomes = await runAll(pool, ['a', 'b', 'c'])
    assert.deepEqual(
      outcomes.map((o) => o.type === 'done' && o.workerId),
      [1, 2, 3],
    )
  })

  it('gives each live worker a number from 1, and a replacement the number of the worker it replaces (Jest: JEST_WORKER_ID)', async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(2, undefined, { recycle: { memoryLimitBytes: 0 } }), deps(f))
    await runAll(pool, ['a', 'b', 'c', 'd', 'e', 'f'])
    const numbers = f.inits.map((init) => init.workerNumber)
    assert.equal(numbers.length, 6, 'a worker per file: the limit of 0 replaces after each')
    assert.deepEqual([...new Set(numbers)].sort(), [1, 2])
  })

  it('gives a pool of one the number 1 for every worker it starts', async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(1, undefined, { recycle: { memoryLimitBytes: 0 } }), deps(f))
    await runAll(pool, ['a', 'b', 'c'])
    assert.deepEqual(
      f.inits.map((init) => init.workerNumber),
      [1, 1, 1],
    )
  })

  it('never replaces a worker that shares the process for its memory: what it measures is the coordinator’s own', async () => {
    // The in-process worker's `memoryBytes` is the whole process's heap, which no replacement
    // frees. The other rules still apply to it.
    for (const memoryLimitBytes of [0, 5000]) {
      const f = fake(() => 'big', undefined, { sharesProcess: true })
      const pool = createPool(options(1, undefined, { recycle: { memoryLimitBytes } }), deps(f))
      const outcomes = await runAll(pool, ['a', 'b', 'c'])
      assert.deepEqual(
        outcomes.map((o) => o.type === 'done' && o.workerId),
        [1, 1, 1],
        `a limit of ${memoryLimitBytes}: one worker took every file`,
      )
    }
    const files = fake(() => 'ok', undefined, { sharesProcess: true })
    const counted = createPool(
      options(1, undefined, { recycle: { maxFilesPerWorker: 2, memoryLimitBytes: 0 } }),
      deps(files),
    )
    const byCount = await runAll(counted, ['a', 'b', 'c'])
    assert.deepEqual(
      byCount.map((o) => o.type === 'done' && o.workerId),
      [1, 1, 2],
      'the file count still replaces it',
    )
    const leaky = fake(() => 'leak', undefined, { sharesProcess: true })
    const byLeak = await runAll(
      createPool(options(1, undefined, { recycle: { memoryLimitBytes: 0 } }), deps(leaky)),
      ['a', 'b'],
    )
    assert.deepEqual(
      byLeak.map((o) => o.type === 'done' && o.workerId),
      [1, 2],
      'and so does a leak of globals',
    )
  })

  describe('the limit on a worker’s init: what its fileDone.memoryBytes is compared with', () => {
    // The pool starts a worker with the limit it enforces, so the worker collects garbage exactly
    // when the pool would replace it: forks and threads, `0` as 0, never for a worker that shares
    // the process (whose init says it shares the process instead), and none without a limit.
    const cases: readonly [
      name: string,
      transport: { readonly kind: PoolKind; readonly sharesProcess?: boolean },
      memoryLimitBytes: number | undefined,
      sent: number | undefined,
    ][] = [
      ['a fork', { kind: 'forks' }, 5000, 5000],
      ['a thread', { kind: 'threads' }, 5000, 5000],
      ['a fork under a limit of 0', { kind: 'forks' }, 0, 0],
      ['a fork under no limit', { kind: 'forks' }, undefined, undefined],
      [
        'a worker that shares the process',
        { kind: 'inline', sharesProcess: true },
        5000,
        undefined,
      ],
    ]
    for (const [name, transport, memoryLimitBytes, sent] of cases) {
      it(`${name}: ${sent === undefined ? 'no limit' : `a limit of ${sent}`}, and the rest of the init as the run made it`, async () => {
        const f = fake(() => 'ok', undefined, transport)
        const pool = createPool(
          options(1, undefined, {
            kind: transport.kind,
            recycle: memoryLimitBytes === undefined ? {} : { memoryLimitBytes },
          }),
          deps(f),
        )
        await runAll(pool, ['a'])
        assert.deepEqual(f.inits, [
          {
            key,
            workerId: 1,
            workerNumber: 1,
            isolation: 'registry',
            provided: {},
            config: undefined,
            ...(sent === undefined ? {} : { memoryLimitBytes: sent }),
            ...(transport.sharesProcess === true ? { sharesProcess: true } : {}),
          },
        ])
      })
    }
  })

  it('keeps a worker whose file left it exactly at the limit: the worker collects only over it and the pool replaces only over it', async () => {
    // 'big' reports 10,000 bytes.
    const f = fake(() => 'big', undefined, { kind: 'forks' })
    const pool = createPool(
      options(1, undefined, { kind: 'forks', recycle: { memoryLimitBytes: 10_000 } }),
      deps(f),
    )
    await runAll(pool, ['a', 'b', 'c'])
    assert.deepEqual(f.started, [1])
  })

  it('does no memory check when the limit is Infinity, and keeps its worker', async () => {
    const f = fake(() => 'big')
    const pool = createPool(
      options(1, undefined, { recycle: { memoryLimitBytes: Number.POSITIVE_INFINITY } }),
      deps(f),
    )
    await runAll(pool, ['a', 'b', 'c'])
    assert.deepEqual(f.started, [1])
  })
})

describe('the file deadline (T9.5)', () => {
  it('kills the worker of a file that runs past it: crashed, with a file timeout, and goes on', async () => {
    const f = fake((file) => (file === 'stuck' ? 'hang' : 'ok'))
    const pool = createPool(options(1, undefined, { fileTimeoutMs: 40 }), deps(f))
    const started = performance.now()
    const stuck = await pool.run(request('stuck'))
    assert.ok(performance.now() - started >= 35, 'it waited for the deadline')
    assert.deepEqual(stuck, {
      type: 'crashed',
      workerId: 1,
      exit: { type: 'timeout', phase: 'file', limitMs: 40 },
    })
    const next = await pool.run(request('after'))
    await pool.close()
    assert.equal(next.type === 'done' && next.workerId, 2, 'a replacement serves the next file')
    assert.ok(f.exited.has(1))
  })

  it('keeps the result of a file that finished as the deadline fired, and blames no other file', async () => {
    const f = fake((file) => (file === 'edge' ? 'done-while-killed' : 'ok'))
    const pool = createPool(options(1, undefined, { fileTimeoutMs: 20 }), deps(f))
    const [edge, after] = await Promise.all([pool.run(request('edge')), pool.run(request('after'))])
    await pool.close()
    assert.equal(edge.type, 'done', 'the file that finished keeps its result')
    assert.equal(edge.type === 'done' && edge.workerId, 1)
    assert.deepEqual(f.ran.get(1), ['edge'], 'the dying worker was given no second file')
    assert.equal(after.type, 'done', 'the next file is not charged with the deadline')
    assert.equal(after.type === 'done' && after.workerId, 2, 'a replacement ran it')
  })

  it('does not fire for a file that ends in time, and does not leave a timer behind', async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(1, undefined, { fileTimeoutMs: 50 }), deps(f))
    const outcomes = await runAll(pool, ['a', 'b', 'c'])
    assert.ok(outcomes.every((o) => o.type === 'done'))
    await sleep(80)
    assert.deepEqual(f.started, [1], 'no worker was killed after its file ended')
  })

  it('counts from when the job is sent, so a slow onStart does not eat the deadline', async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(1, undefined, { fileTimeoutMs: 40 }), deps(f))
    const outcome = await pool.run(request('a', { onStart: () => sleep(80) }))
    await pool.close()
    assert.equal(outcome.type, 'done')
  })

  it('is not a timeout for a file the run aborted', async () => {
    const f = fake((file) => (file === 'stuck' ? 'hang' : 'ok'))
    const controller = new AbortController()
    const pool = createPool(
      options(1, undefined, { fileTimeoutMs: 5000 }),
      deps(f, { signal: controller.signal }),
    )
    const stuck = pool.run(request('stuck'))
    await sleep(10)
    controller.abort()
    assert.deepEqual(await stuck, { type: 'aborted' })
    await pool.close()
  })
})

describe('cancelling and forcing', () => {
  it('cancelQueued gives up the waiting files and lets the running one finish', async () => {
    const f = fake((file) => (file === 'slow' ? 'hang' : 'ok'))
    const pool = createPool(options(1), deps(f))
    const slow = pool.run(request('slow'))
    const waiting = [pool.run(request('b')), pool.run(request('c'))]
    await sleep(10)
    pool.cancelQueued()
    assert.deepEqual(await Promise.all(waiting), [{ type: 'aborted' }, { type: 'aborted' }])
    assert.deepEqual(await pool.run(request('d')), { type: 'aborted' }, 'nothing starts after it')
    assert.deepEqual(f.ran.get(1), ['slow'], 'the running file was not touched')
    assert.equal(f.exited.size, 0, 'and neither was its worker')
    const closed = pool.close()
    assert.deepEqual(await slow, { type: 'aborted' })
    await closed
  })

  it('cancelQueued gives up a file whose worker is still starting, and keeps that worker', async () => {
    // The bail comes while the pool starts a worker for the file (`maxWorkers` above the workers
    // alive): the file is not sent once the worker is up.
    const f = fake(() => 'ok', undefined, { createMs: 20 })
    const pool = createPool(options(2), deps(f))
    const first = pool.run(request('a'))
    await until(() => f.inits.length === 1, 'a worker starting for a')
    pool.cancelQueued()
    assert.deepEqual(await first, { type: 'aborted' })
    await until(() => f.started.length === 1, 'the worker finishing its start')
    await pool.close()
    assert.deepEqual(f.jobs, [], 'a was never sent')
  })

  it('cancelQueued keeps a file whose onStart is pending from being sent', async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(1), deps(f))
    const announced = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const first = pool.run(
      request('a', {
        onStart: async () => {
          announced.resolve()
          await release.promise
        },
      }),
    )
    await announced.promise
    pool.cancelQueued()
    release.resolve()
    assert.deepEqual(await first, { type: 'aborted' })
    assert.deepEqual(f.jobs, [], 'a was never sent')
    assert.equal(f.exited.size, 0, 'its worker is kept')
    await pool.close()
  })

  it('a force signal kills every worker at once, even one that is stopping slowly', async () => {
    // Workers whose graceful stop never ends: only a kill does.
    const f = fake(() => 'ok', undefined, { slowStop: true })
    const force = new AbortController()
    const pool = createPool(options(2), deps(f, { forceSignal: force.signal }))
    await Promise.all([pool.run(request('a')), pool.run(request('b'))])
    pool.drain()
    await sleep(20)
    assert.equal(f.exited.size, 0, 'the graceful stops are hanging')
    const closing = pool.close()
    await sleep(20)
    assert.equal(f.exited.size, 0, 'and close is waiting for them')
    force.abort()
    await closing
    assert.deepEqual([...f.exited].sort(), [1, 2], 'the force kill ended both at once')
  })

  it('a force signal gives up on a file an inline worker is stuck in, and does not wait for it to wind down', {
    timeout: 10_000,
  }, async () => {
    // A worker no stop and no kill ends: what a file that can't be cancelled does to the process
    // that is running it. Only the force signal is allowed to stop waiting for it.
    const f = fake(() => 'hang', undefined, { unkillable: true, sharesProcess: true })
    const abort = new AbortController()
    const force = new AbortController()
    const pool = createPool(
      options(1),
      deps(f, { signal: abort.signal, forceSignal: force.signal }),
    )
    const running = pool.run(request('stuck'))
    await sleep(10)
    abort.abort()
    const closing = pool.close()
    const state = watch(Promise.all([running, closing]))
    await sleep(20)
    assert.equal(state.settled, false, 'the first abort still waits for the worker')
    force.abort()
    assert.deepEqual(await running, { type: 'aborted' })
    await closing
    assert.equal(f.exited.size, 0, 'the worker is still there: nothing could end it')
  })

  it('a force signal still waits for the exit of a worker that does not share the process', async () => {
    const f = fake(() => 'hang', undefined, { unkillable: true, kind: 'forks' })
    const force = new AbortController()
    const pool = createPool(options(1), deps(f, { forceSignal: force.signal }))
    const running = pool.run(request('stuck'))
    await sleep(10)
    const closing = pool.close()
    force.abort()
    const state = watch(Promise.all([running, closing]))
    await sleep(20)
    assert.equal(state.settled, false, 'a child that is still alive is waited for')
    f.end(1)
    await closing
    assert.deepEqual(await running, { type: 'aborted' })
  })

  it('a force signal already aborted starts no worker', async () => {
    const f = fake(() => 'ok')
    const force = new AbortController()
    force.abort()
    const pool = createPool(options(1), deps(f, { forceSignal: force.signal }))
    assert.deepEqual(await pool.run(request('a')), { type: 'aborted' })
    await pool.close()
    assert.deepEqual(f.started, [])
  })
})

describe('a pool kept across runs (B23c, watch)', () => {
  it('interrupt gives up the waiting files, kills the running one, and keeps the pool open', async () => {
    const f = fake((file) => (file === 'slow' ? 'hang' : 'ok'))
    const pool = createPool(options(2), deps(f))
    assert.equal((await pool.run(request('warm'))).type, 'done')
    const slow = pool.run(request('slow'))
    await until(() => f.ran.get(1)?.includes('slow') === true, 'the slow file starting')
    const waiting = [pool.run(request('b')), pool.run(request('c'))]
    await until(() => f.started.length === 2, 'a second worker taking b')
    pool.interrupt()
    assert.deepEqual(await slow, { type: 'aborted' }, 'a killed file is given up, not crashed')
    const outcomes = await Promise.all(waiting)
    assert.ok(
      outcomes.some((outcome) => outcome.type === 'aborted'),
      'c never started',
    )
    await until(() => f.exited.has(1), 'the worker running slow being killed')
    // The next run still has a pool: the worker that was idle (or a new one) takes the file.
    const next = await pool.run(request('d'))
    assert.equal(next.type, 'done')
    assert.ok(!f.exited.has(next.type === 'done' ? next.workerId : 0))
    await pool.close()
  })

  it('interrupt gives up a file whose worker is still starting, and keeps that worker', async () => {
    const f = fake(() => 'ok', undefined, { createMs: 20 })
    const pool = createPool(options(1), deps(f))
    const first = pool.run(request('a'))
    pool.interrupt()
    assert.deepEqual(await first, { type: 'aborted' })
    const next = await pool.run(request('b'))
    assert.deepEqual(
      next.type === 'done' ? next.workerId : next.type,
      1,
      'the started worker serves the next run',
    )
    assert.deepEqual(f.ran.get(1), ['b'], 'a was never sent')
    await pool.close()
  })

  it('retire stops the idle workers it picks now, and a busy one after its file', async () => {
    const f = fake((file) => (file === 'slow' ? 'hang' : 'ok'))
    const pool = createPool(options(3), deps(f))
    await Promise.all([pool.run(request('a')), pool.run(request('o', { key: otherKey }))])
    assert.deepEqual([...f.started].sort(), [1, 2])
    const otherId = f.ran.get(1)?.includes('o') === true ? 1 : 2
    const keptId = otherId === 1 ? 2 : 1
    pool.retire((workerKey) => workerKey.environment === 'jsdom')
    await until(() => f.exited.has(otherId), 'the picked idle worker stopping')
    assert.equal(f.exited.has(keptId), false, 'the other key is kept')
    const again = await pool.run(request('b'))
    assert.deepEqual(again.type === 'done' ? again.workerId : again.type, keptId)
    // A busy worker finishes its file first.
    const outcome = pool.run(request('c'))
    pool.retire(() => true)
    assert.equal((await outcome).type, 'done')
    await until(() => f.exited.has(keptId), 'the busy worker stopping after its file')
    await pool.close()
  })

  it('retire resolves once the workers it picks are gone, one that was still starting included', async () => {
    const f = fake(() => 'ok', undefined, { createMs: 20 })
    const pool = createPool(options(2), deps(f))
    assert.equal((await pool.run(request('a'))).type, 'done')
    // A second worker is starting when its run is interrupted: it comes up idle, for the next run.
    const given = pool.run(request('o', { key: otherKey }))
    pool.interrupt()
    assert.deepEqual(await given, { type: 'aborted' })
    const retired = pool.retire(() => true)
    const state = watch(retired)
    assert.equal(state.settled, false, 'not before the starting worker is gone too')
    await retired
    assert.deepEqual([...f.exited].sort(), [1, 2], 'the idle worker and the one that was starting')
    await pool.close()
  })

  it('resetFailures lets a key whose three starts failed try again in the next run', async () => {
    // The first three starts fail; every one after works.
    const f = fake(
      () => 'ok',
      (attempt) => attempt <= 3,
    )
    const pool = createPool(options(1), deps(f))
    const first = await Promise.all(['a', 'b', 'c', 'd'].map((file) => pool.run(request(file))))
    assert.deepEqual(
      first.map((outcome) => outcome.type),
      ['start-failed', 'start-failed', 'start-failed', 'start-failed'],
      'the fourth file is failed with the third start: nothing is alive to run it',
    )
    pool.resetFailures()
    assert.equal((await pool.run(request('e'))).type, 'done', 'the next run starts a worker')
    await pool.close()
    assert.deepEqual(f.started, [4])
  })

  it('sends the stale modules asked for when a worker takes a file, and none when the list is empty', async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(1), deps(f))
    const asked: number[] = []
    await pool.run(
      request('a', {
        staleModules: (workerId) => {
          asked.push(workerId)
          return ['/p/b.ts']
        },
      }),
    )
    await pool.run(request('b', { staleModules: () => [] }))
    await pool.close()
    assert.deepEqual(asked, [1])
    assert.deepEqual(
      f.jobs.map(({ job }) => job.staleModules),
      [['/p/b.ts'], undefined],
    )
  })
})

describe('workers at the realm tier, which serve several projects', () => {
  // At `realm` the key names no project: every project's files share it.
  const realmKey = workerKeyOf({
    project: 'p',
    pool: 'inline',
    isolation: 'realm',
    environment: 'node',
    environmentOptions: {},
    execArgv: [],
  })

  function realmDeps(f: Fake, extra: Partial<PoolDeps> = {}): PoolDeps {
    return deps(f, {
      init: (workerKey, workerId, project): WorkerInit => ({
        key: workerKey,
        workerId,
        isolation: 'realm',
        provided: {},
        config: undefined as never,
        ...(project === undefined ? {} : { project }),
      }),
      project: (identity) => ({ identity, config: { name: identity } as never, provided: {} }),
      ...extra,
    })
  }

  function realmRequest(file: string, project: string, extra: Partial<FileRequest> = {}) {
    const job: FileJob = { file, fileId: `id:${file}` as TaskId, updateSnapshots: 'none', project }
    return request(file, { key: realmKey, job, ...extra })
  }

  /** Each worker's projects: the one it started with, then each sent with a file, in order. */
  function projectsByWorker(f: Fake): Map<number, string[]> {
    const byWorker = new Map<number, string[]>()
    for (const init of f.inits) byWorker.set(init.workerId, [init.project ?? '?'])
    for (const { workerId, project } of f.jobs) {
      if (project !== undefined) byWorker.get(workerId)?.push(project)
    }
    return byWorker
  }

  const sixFiles = [
    ['a1', 'a'],
    ['b1', 'b'],
    ['c1', 'c'],
    ['a2', 'a'],
    ['b2', 'b'],
    ['c2', 'c'],
  ] as const

  it("runs three projects' files at maxWorkers 2 on two workers, and retires none", async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(2), realmDeps(f))
    const outcomes = await Promise.all(
      sixFiles.map(([file, project]) => pool.run(realmRequest(file, project))),
    )
    assert.ok(outcomes.every((outcome) => outcome.type === 'done'))
    assert.deepEqual(f.started, [1, 2])
    assert.equal(f.exited.size, 0, 'no worker was stopped to make room for another project')
    await pool.close()
  })

  it("sends each worker a project's config once, with its first file of that project", async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(2), realmDeps(f))
    await Promise.all(sixFiles.map(([file, project]) => pool.run(realmRequest(file, project))))
    await pool.close()
    for (const [workerId, projects] of projectsByWorker(f)) {
      assert.equal(new Set(projects).size, projects.length, `worker ${workerId}: ${projects}`)
      // Every file the worker ran is of a project it has (booted, or was sent before the file).
      const ran = f.jobs.filter((entry) => entry.workerId === workerId)
      for (const { job } of ran) assert.ok(projects.includes(job.project ?? ''), job.file)
    }
    // The project a worker started with is never sent again.
    for (const init of f.inits) {
      assert.equal(
        f.jobs.some((entry) => entry.workerId === init.workerId && entry.project === init.project),
        false,
      )
    }
  })

  it("prefers an idle worker that already booted the file's project", async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(2), realmDeps(f))
    await Promise.all([pool.run(realmRequest('a1', 'a')), pool.run(realmRequest('b1', 'b'))])
    const b2 = await pool.run(realmRequest('b2', 'b'))
    const a2 = await pool.run(realmRequest('a2', 'a'))
    await pool.close()
    const workerOf = (file: string) => f.jobs.find((entry) => entry.job.file === file)?.workerId
    assert.equal(b2.type === 'done' && b2.workerId, workerOf('b1'))
    assert.equal(a2.type === 'done' && a2.workerId, workerOf('a1'))
    // Neither worker was sent the other's project.
    assert.deepEqual(
      f.jobs.flatMap((entry) => (entry.project === undefined ? [] : [entry.project])),
      [],
    )
  })

  it("takes any idle worker of the key when none booted the file's project", async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(1), realmDeps(f))
    await pool.run(realmRequest('a1', 'a'))
    await pool.run(realmRequest('b1', 'b'))
    await pool.close()
    assert.deepEqual(f.started, [1])
    assert.deepEqual(
      f.jobs.map((entry) => [entry.job.file, entry.project ?? null]),
      [
        ['a1', null],
        ['b1', 'b'],
      ],
    )
  })

  it("hands retire each worker's projects", async () => {
    const f = fake(() => 'ok')
    const pool = createPool(options(1), realmDeps(f))
    await pool.run(realmRequest('a1', 'a'))
    await pool.run(realmRequest('b1', 'b'))
    const seen: string[][] = []
    await pool.retire((_key, projects) => {
      seen.push([...projects])
      return false
    })
    assert.deepEqual(seen, [['a', 'b']])
    assert.equal(f.exited.size, 0)
    await pool.retire((_key, projects) => projects.has('b'))
    assert.deepEqual([...f.exited], [1])
    await pool.close()
  })

  it('fails the file whose project the run cannot give, and keeps the worker', async () => {
    const f = fake(() => 'ok')
    const refused = new OrchestratorError('ORCH_BAD_INIT', 'no project b')
    const pool = createPool(
      options(1),
      realmDeps(f, {
        project: (identity) => {
          if (identity === 'b') throw refused
          return { identity, config: { name: identity } as never, provided: {} }
        },
      }),
    )
    await pool.run(realmRequest('a1', 'a'))
    const b1 = await pool.run(realmRequest('b1', 'b'))
    const a2 = await pool.run(realmRequest('a2', 'a'))
    await pool.close()
    assert.equal(b1.type, 'start-failed')
    assert.equal(b1.type === 'start-failed' && b1.error, refused)
    assert.equal(a2.type === 'done' && a2.workerId, 1)
    assert.deepEqual(f.started, [1])
  })
})
