// D301, paired start costs: a deterministic model of the pool's sizing over several runs, for
// `sizing-model.test.ts` only (as `schedule-sim.ts` is `schedule-sim.test.ts`'s). It runs the
// pool's own decision (`startDecision`), the real sequencer and plan over a simulated clock, under
// two sets of rules: `main`, the start costs as cb2bef03 measured them (a first file over its last
// duration), and `paired`, a first file over that same file's own warm time. Nothing here is a
// measurement: every number is the model's.
import type { FileHistory, ScheduleInput } from '@provino/types'
import { seededRandom } from './schedule-sim.ts'
import { createHistorySequencer } from './sequencer.ts'
import {
  type BusyWorker,
  coldStartSample,
  initialWorkers,
  insertSorted,
  isMs,
  keyColdStartMs,
  keyStartCostMs,
  learnsColdStart,
  median,
  medianSorted,
  nextHistory,
  plannedPerKey,
  predictedTime,
  type StartCost,
  type StartDecision,
  shouldStartAnother,
  startDecision,
} from './sizing.ts'

/** The newest samples a cache keeps per key and kind, as `cache.ts` does. */
const KEPT_SAMPLES = 5

// The start cost and growth rules of cb2bef03, frozen here so the main-vs-paired comparison
// outlives them.
/** main's growth: every busy worker on its file longer than S, or one past its prediction by S. */
function mainOutgrown(busy: readonly BusyWorker[], startCostMs: number): boolean {
  if (busy.length === 0 || !isMs(startCostMs)) return false
  if (busy.every((worker) => worker.elapsedMs > startCostMs)) return true
  return busy.some(
    (worker) =>
      worker.expectedMs !== undefined && worker.elapsedMs - worker.expectedMs > startCostMs,
  )
}

/** main's re-check: when `mainOutgrown` would hold. */
function mainMsUntilOutgrown(busy: readonly BusyWorker[], startCostMs: number): number | undefined {
  if (busy.length === 0 || !isMs(startCostMs)) return undefined
  let latest = Number.NEGATIVE_INFINITY
  let soonest = Number.POSITIVE_INFINITY
  for (const { elapsedMs, expectedMs } of busy) {
    latest = Math.max(latest, startCostMs - elapsedMs)
    if (expectedMs !== undefined) soonest = Math.min(soonest, expectedMs + startCostMs - elapsedMs)
  }
  return Math.max(0, Math.min(latest, soonest)) + 1
}

/** main's rules: what `pool.ts` and `cache.ts` did before paired samples. */
export const MAIN_RULES: {
  readonly startCostSample: (
    readyMs: number,
    fileMs: number,
    expectedMs: number | undefined,
  ) => number
  readonly keyStartCost: (costs: {
    readonly whole: readonly number[]
    readonly ready: readonly number[]
  }) => number | undefined
  readonly startDecision: typeof startDecision
} = {
  startDecision(input) {
    const { live, starting, waiting, planned, busy, startCostMs } = input
    if (live + starting === 0) return { start: true }
    const before = planned ?? initialWorkers(waiting + live + starting, input.maxWorkers)
    if (live + starting < before) return { start: true }
    if (starting > 0) return { start: false }
    if (planned === undefined) {
      const fileMs = input.medianFileMs ?? input.warmLongestMs
      if (shouldStartAnother({ live, backlogMs: waiting * fileMs, startCostMs })) {
        return { start: true }
      }
    }
    if (mainOutgrown(busy, startCostMs)) return { start: true }
    const decision: StartDecision = {
      start: false,
      recheckInMs: mainMsUntilOutgrown(busy, startCostMs),
    }
    return decision
  },
  startCostSample(readyMs, fileMs, expectedMs) {
    return readyMs + (expectedMs === undefined ? 0 : Math.max(0, fileMs - expectedMs))
  },
  keyStartCost(costs) {
    return medianSorted(costs.whole) ?? medianSorted(costs.ready)
  },
}

/** Which start cost rules a model run follows. */
export type Rules = 'main' | 'paired'

/** A worker key of the model: what starting one of its workers costs. */
export interface ModelKey {
  readonly keyId: string
  /** Spawn to ready, ms. */
  readonly readyMs: number
  /** What a worker's first file takes over its warm time, ms. */
  readonly coldMs: number
}

/** A test file of the model. */
export interface ModelFile {
  readonly path: string
  readonly keyId: string
  /** Its time on a warm worker, in core's clock, ms. */
  readonly warmMs: number
  readonly sizeBytes: number
  /** It cannot end before `partner` has been sent to a worker for `afterMs`. */
  readonly blocksOn?: { readonly partner: string; readonly afterMs: number }
}

/** What the model keeps across runs: the results cache, and a session's pool. */
export interface ModelState {
  readonly history: Map<string, FileHistory>
  /** Per key: main's whole samples, or paired's ready and cold ones, newest last. */
  readonly costs: Map<string, { whole: number[]; ready: number[]; cold: number[] }>
  /** A watch session's pool, kept across its runs. */
  session?: ModelPool
  /** How many runs this state has seen (the history's `at`). */
  runs: number
}

/** A fresh state: an empty cache. */
export function emptyState(): ModelState {
  return { history: new Map(), costs: new Map(), runs: 0 }
}

/** A copy of `state`'s cache, with no session. */
export function cloneState(state: ModelState): ModelState {
  return {
    history: new Map(state.history),
    costs: new Map(
      [...state.costs].map(([keyId, c]) => [
        keyId,
        { whole: [...c.whole], ready: [...c.ready], cold: [...c.cold] },
      ]),
    ),
    runs: state.runs,
  }
}

/** One model run's options. */
export interface ModelRun {
  readonly rules: Rules
  readonly keys: readonly ModelKey[]
  /** The files of each key, in the order the projects are configured. */
  readonly files: readonly ModelFile[]
  readonly maxWorkers: number
  /** What the pool's clock adds to each file's core time, ms. */
  readonly overheadMs: number
  /** A watch session: the pool and its workers carry over, and nothing is planned. */
  readonly session?: boolean
  /** One worker in the coordinator's process: no sizing, no samples. */
  readonly inline?: boolean
  /** A `-t` run. */
  readonly partial?: boolean
  /** Files that fail. */
  readonly failing?: ReadonlySet<string>
  /** The run is aborted at this time. */
  readonly abortAtMs?: number
}

/** A start cost sample, as the model's pool reported it. */
export interface ModelSample {
  readonly keyId: string
  readonly path: string
  /** main: the whole sample; paired: spawn to ready. */
  readonly readyMs: number
  readonly coldMs?: number
}

/** What one model run did. */
export interface ModelTrace {
  readonly order: readonly string[]
  readonly plan: ReadonlyMap<string, number>
  readonly spawns: readonly { readonly keyId: string; readonly at: number }[]
  readonly starts: ReadonlyMap<
    string,
    { readonly start: number; readonly workerId: number; readonly first: boolean }
  >
  readonly wall: number
  /** The recorded start cost of each key once the run is over, ms. */
  readonly startCost: ReadonlyMap<string, number | undefined>
  readonly samples: readonly ModelSample[]
  /** Live plus starting workers at their highest. */
  readonly peakWorkers: number
}

/** The recorded start cost of `keyId` under `rules`, as the next run reads it. */
export function recordedStartCost(
  state: ModelState,
  keyId: string,
  rules: Rules,
): number | undefined {
  const costs = state.costs.get(keyId)
  if (costs === undefined) return undefined
  if (rules === 'main') return median(costs.whole)
  return keyStartCostMs({ ready: [], cold: [] }, recordedOf(state, keyId))
}

/** paired's recorded `StartCost` of `keyId`, as `ResultsCache.startCost` reads it. */
export function recordedOf(state: ModelState, keyId: string): StartCost | undefined {
  const costs = state.costs.get(keyId)
  const readyMs = costs === undefined ? undefined : median(costs.ready)
  if (costs === undefined || readyMs === undefined) return undefined
  const coldMs = median(costs.cold)
  return coldMs === undefined ? { readyMs } : { readyMs, coldMs }
}

function costsOf(
  state: ModelState,
  keyId: string,
): { whole: number[]; ready: number[]; cold: number[] } {
  let costs = state.costs.get(keyId)
  if (costs === undefined) {
    costs = { whole: [], ready: [], cold: [] }
    state.costs.set(keyId, costs)
  }
  return costs
}

function keep(list: number[], value: number): void {
  list.push(value)
  if (list.length > KEPT_SAMPLES) list.splice(0, list.length - KEPT_SAMPLES)
}

interface Event {
  readonly at: number
  readonly seq: number
  readonly fire: () => void
  cancelled: boolean
}

interface MSlot {
  readonly id: number
  readonly keyId: string
  state: 'idle' | 'busy'
  stopping: boolean
  files: number
  readyMs: number | undefined
  busySince: number | undefined
  expectedMs: number | undefined
}

interface MWaiter {
  readonly file: ModelFile
  readonly keyId: string
  readonly expectedMs: number | undefined
  readonly warmMs: number | undefined
}

/** The pool's state the model keeps: across the runs of a session, else one run's. */
export interface ModelPool {
  readonly slots: Set<MSlot>
  readonly inRun: Map<string, { whole: number[]; ready: number[]; cold: number[] }>
  readonly fileTimes: number[]
  nextWorkerId: number
}

function newPool(): ModelPool {
  return { slots: new Set(), inRun: new Map(), fileTimes: [], nextWorkerId: 1 }
}

/**
 * `run`'s files in the run's order: each key's (each project's) files through the real sequencer,
 * with `coldStartMs` under paired rules on a pool that sizes (a number, or `null` while the key
 * has learned none) and omitted otherwise.
 */
function orderOf(
  state: ModelState,
  run: ModelRun,
): { readonly queue: ModelFile[]; readonly learning: Set<string> } {
  const sequencer = createHistorySequencer({ unknownFirst: true, shardFallback: 'sha1-slice' })
  const hinted = run.rules === 'paired' && run.inline !== true
  const byPath = new Map(run.files.map((file) => [file.path, file]))
  const queue: ModelFile[] = []
  const learning = new Set<string>()
  for (const { keyId } of run.keys) {
    const coldStartMs = recordedOf(state, keyId)?.coldMs ?? null
    const inputs: ScheduleInput[] = run.files
      .filter((file) => file.keyId === keyId)
      .map((file) => {
        const history = state.history.get(file.path)
        return {
          path: file.path,
          project: keyId,
          sizeBytes: file.sizeBytes,
          ...(history === undefined ? {} : { history }),
          ...(hinted ? { coldStartMs } : {}),
        }
      })
    for (const input of sequencer.sort(inputs)) queue.push(byPath.get(input.path) as ModelFile)
    if (learnsColdStart(inputs)) learning.add(keyId)
  }
  return { queue, learning }
}

/** The predicted time of `file` as the run reads it: paired's `predictedTime`, or main's usable duration. */
function predictedOf(state: ModelState, file: ModelFile, rules: Rules): number | undefined {
  const history = state.history.get(file.path)
  if (rules === 'paired') return predictedTime(history, undefined)
  return history !== undefined && !history.failed && history.partial !== true
    ? history.durationMs
    : undefined
}

/**
 * Runs `run` once over `state` (which it updates: the history, the start costs, a session's
 * pool) and returns what happened. Deterministic: the same state and run give the same trace.
 */
export function runModel(state: ModelState, run: ModelRun): ModelTrace {
  const { rules, overheadMs } = run
  const sized = run.inline !== true
  const maxWorkers = run.inline === true ? 1 : run.maxWorkers
  const keyOf = new Map(run.keys.map((key) => [key.keyId, key]))
  const at = state.runs++
  const { queue, learning } = orderOf(state, run)

  // The plan, as `run.ts` makes it: none for a session or a pool of one.
  let plan = new Map<string, number>()
  if (sized && run.session !== true && maxWorkers > 1) {
    plan = plannedPerKey(
      queue.map((file) => ({ keyId: file.keyId, predictedMs: predictedOf(state, file, rules) })),
      (keyId) => recordedStartCost(state, keyId, rules),
      maxWorkers,
      learning,
    )
  }

  let pool: ModelPool
  if (run.session === true) {
    state.session ??= newPool()
    pool = state.session
  } else pool = newPool()

  // The simulated clock and its events, in time order, then in the order they were set.
  let now = 0
  let seq = 0
  const events: Event[] = []
  const schedule = (ms: number, fire: () => void): Event => {
    const event: Event = { at: now + Math.max(0, ms), seq: seq++, fire, cancelled: false }
    let low = 0
    let high = events.length
    while (low < high) {
      const middle = (low + high) >> 1
      const other = events[middle] as Event
      if (other.at < event.at || (other.at === event.at && other.seq < event.seq)) low = middle + 1
      else high = middle
    }
    events.splice(low, 0, event)
    return event
  }

  const spawns: { keyId: string; at: number }[] = []
  const starts = new Map<string, { start: number; workerId: number; first: boolean }>()
  const samples: ModelSample[] = []
  const sentAt = new Map<string, number>()
  /** Blocking files whose partner has not been sent yet: they end once it has. */
  const blocked = new Map<string, () => void>()
  const waiters: MWaiter[] = []
  const waitingByKey = new Map<string, number>()
  const keySpawning = new Map<string, number>()
  const rechecks = new Map<string, Event>()
  const running = new Map<MSlot, Event | undefined>()
  let spawning = 0
  let aborted = false
  let draining = false
  let unresolved = queue.length
  let wall = 0
  let peakWorkers = 0
  const cut = (): boolean => aborted

  const inRunOf = (keyId: string): { whole: number[]; ready: number[]; cold: number[] } => {
    let costs = pool.inRun.get(keyId)
    if (costs === undefined) {
      costs = { whole: [], ready: [], cold: [] }
      pool.inRun.set(keyId, costs)
    }
    return costs
  }
  const coldOf = (keyId: string): number =>
    keyColdStartMs(inRunOf(keyId).cold, recordedOf(state, keyId))
  const startCostFor = (keyId: string): number => {
    if (rules === 'main') {
      return (
        MAIN_RULES.keyStartCost(inRunOf(keyId)) ??
        recordedStartCost(state, keyId, 'main') ??
        Number.POSITIVE_INFINITY
      )
    }
    return keyStartCostMs(inRunOf(keyId), recordedOf(state, keyId)) ?? Number.POSITIVE_INFINITY
  }
  const usableSlot = (slot: MSlot): boolean => !slot.stopping
  const takeWaiter = (index: number): MWaiter => {
    const [waiter] = waiters.splice(index, 1) as [MWaiter]
    const left = (waitingByKey.get(waiter.keyId) ?? 1) - 1
    if (left > 0) waitingByKey.set(waiter.keyId, left)
    else waitingByKey.delete(waiter.keyId)
    return waiter
  }
  const notePeak = (): void => {
    let live = 0
    for (const slot of pool.slots) if (usableSlot(slot)) live++
    peakWorkers = Math.max(peakWorkers, live + spawning)
  }

  function retire(slot: MSlot): void {
    if (slot.stopping) return
    slot.stopping = true
    schedule(0, () => {
      pool.slots.delete(slot)
      pump()
    })
  }

  function recheckLater(keyId: string, ms: number | undefined): void {
    const set = rechecks.get(keyId)
    if (set !== undefined) set.cancelled = true
    if (ms === undefined) {
      rechecks.delete(keyId)
      return
    }
    rechecks.set(
      keyId,
      schedule(ms, () => {
        rechecks.delete(keyId)
        pump()
      }),
    )
  }

  function startsNow(waiter: MWaiter): boolean {
    if (!sized) return true
    const { keyId } = waiter
    let live = 0
    const busy: BusyWorker[] = []
    let warmLongest = 0
    const coldMs = rules === 'paired' ? coldOf(keyId) : undefined
    for (const slot of pool.slots) {
      if (!usableSlot(slot) || slot.keyId !== keyId) continue
      live++
      if (slot.busySince === undefined) continue
      const elapsedMs = now - slot.busySince
      const first = slot.readyMs !== undefined
      busy.push({
        elapsedMs,
        expectedMs: slot.expectedMs,
        ...(first && coldMs !== undefined ? { coldMs } : {}),
      })
      if (!first) warmLongest = Math.max(warmLongest, elapsedMs)
    }
    const planned = plan.get(keyId)
    const decide = rules === 'main' ? MAIN_RULES.startDecision : startDecision
    const decision = decide({
      live,
      starting: keySpawning.get(keyId) ?? 0,
      waiting: waitingByKey.get(keyId) ?? 0,
      planned: planned === undefined ? undefined : Math.min(maxWorkers, Math.max(1, planned)),
      maxWorkers,
      busy,
      warmLongestMs: warmLongest,
      medianFileMs: medianSorted(pool.fileTimes),
      startCostMs: startCostFor(keyId),
    })
    if (decision.start) return true
    if ('recheckInMs' in decision) recheckLater(keyId, decision.recheckInMs)
    return false
  }

  function pump(): void {
    if (aborted) return
    let holding: Set<string> | undefined
    for (let index = 0; index < waiters.length; ) {
      const waiter = waiters[index] as MWaiter
      if (holding?.has(waiter.keyId) === true) {
        index++
        continue
      }
      let idle: MSlot | undefined
      for (const slot of pool.slots) {
        if (usableSlot(slot) && slot.keyId === waiter.keyId && slot.state === 'idle') {
          idle = slot
          break
        }
      }
      if (idle !== undefined) {
        takeWaiter(index)
        execute(idle, waiter)
      } else if (pool.slots.size + spawning < maxWorkers) {
        if (!startsNow(waiter)) {
          holding ??= new Set()
          holding.add(waiter.keyId)
          if (holding.size === waitingByKey.size) break
          index++
          continue
        }
        takeWaiter(index)
        spawnFor(waiter)
      } else {
        const other = [...pool.slots].find((slot) => slot.state === 'idle' && usableSlot(slot))
        if (other !== undefined) retire(other)
        return
      }
    }
    if (draining) {
      for (const slot of pool.slots) if (slot.state === 'idle' && usableSlot(slot)) retire(slot)
    }
  }

  function spawnFor(waiter: MWaiter): void {
    const { keyId } = waiter
    const key = keyOf.get(keyId) as ModelKey
    spawning++
    keySpawning.set(keyId, (keySpawning.get(keyId) ?? 0) + 1)
    spawns.push({ keyId, at: now })
    notePeak()
    const spawnedAt = now
    schedule(key.readyMs, () => {
      spawning--
      keySpawning.set(keyId, (keySpawning.get(keyId) ?? 1) - 1)
      if (aborted) return
      const readyMs = sized ? Math.max(0, now - spawnedAt) : undefined
      if (readyMs !== undefined) insertSorted(inRunOf(keyId).ready, readyMs)
      const slot: MSlot = {
        id: pool.nextWorkerId++,
        keyId,
        state: 'idle',
        stopping: false,
        files: 0,
        readyMs,
        busySince: undefined,
        expectedMs: undefined,
      }
      pool.slots.add(slot)
      execute(slot, waiter)
      if (sized) pump()
    })
  }

  function execute(slot: MSlot, waiter: MWaiter): void {
    const { file } = waiter
    const key = keyOf.get(file.keyId) as ModelKey
    const first = slot.files === 0
    slot.state = 'busy'
    if (sized) {
      slot.busySince = now
      slot.expectedMs = waiter.expectedMs
    }
    const sent = now
    sentAt.set(file.path, sent)
    starts.set(file.path, { start: sent, workerId: slot.id, first })
    blocked.get(file.path)?.()
    const ownMs = file.warmMs + (first ? key.coldMs : 0) + overheadMs
    const finish = (endAt: number): void => {
      running.set(
        slot,
        schedule(endAt - now, () => ended(slot, waiter, sent, first)),
      )
    }
    const { blocksOn } = file
    if (blocksOn === undefined) finish(sent + ownMs)
    else {
      const partnerSent = sentAt.get(blocksOn.partner)
      if (partnerSent !== undefined) finish(Math.max(sent + ownMs, partnerSent + blocksOn.afterMs))
      else {
        running.set(slot, undefined)
        blocked.set(blocksOn.partner, () => {
          blocked.delete(blocksOn.partner)
          finish(Math.max(sent + ownMs, now + blocksOn.afterMs))
        })
      }
    }
  }

  function ended(slot: MSlot, waiter: MWaiter, sent: number, first: boolean): void {
    running.delete(slot)
    const { file } = waiter
    const poolMs = Math.max(0, now - (slot.busySince ?? sent))
    const coreMs = Math.max(0, now - sent - overheadMs)
    const pass = run.failing?.has(file.path) !== true
    slot.busySince = undefined
    measured(slot, waiter, poolMs, pass ? coreMs : undefined)
    slot.state = 'idle'
    slot.files++
    wall = Math.max(wall, now)
    // What `runFile` records once the file is done.
    const previous = state.history.get(file.path)
    const partial = run.partial === true
    state.history.set(
      file.path,
      rules === 'paired'
        ? nextHistory(previous, {
            durationMs: coreMs,
            failed: !pass,
            tests: 1,
            at,
            partial,
            wholeWarm: !first && pass && !partial && !cut(),
          })
        : {
            durationMs: coreMs,
            failed: !pass,
            tests: 1,
            at,
            ...(partial ? { partial: true } : {}),
          },
    )
    unresolved--
    pump()
  }

  function measured(
    slot: MSlot,
    waiter: MWaiter,
    poolMs: number,
    coreMs: number | undefined,
  ): void {
    if (!sized) return
    const { readyMs } = slot
    if (readyMs === undefined) {
      insertSorted(pool.fileTimes, poolMs)
      return
    }
    slot.readyMs = undefined
    const { keyId } = waiter
    const recorded = costsOf(state, keyId)
    if (rules === 'main') {
      const cost = MAIN_RULES.startCostSample(readyMs, poolMs, waiter.expectedMs)
      insertSorted(inRunOf(keyId).whole, cost)
      keep(recorded.whole, cost)
      samples.push({ keyId, path: waiter.file.path, readyMs: cost })
      return
    }
    const coldMs = coldStartSample(coreMs, waiter.warmMs)
    if (coldMs !== undefined) insertSorted(inRunOf(keyId).cold, coldMs)
    keep(recorded.ready, readyMs)
    if (coldMs !== undefined) keep(recorded.cold, coldMs)
    samples.push({
      keyId,
      path: waiter.file.path,
      readyMs,
      ...(coldMs === undefined ? {} : { coldMs }),
    })
  }

  // Every file is requested at t = 0, in queue order, then the run drains (a session never does).
  for (const file of queue) {
    const history = state.history.get(file.path)
    const expectedMs = predictedOf(state, file, rules)
    const warmMs = rules === 'paired' && run.partial !== true ? history?.warmMs : undefined
    waiters.push({ file, keyId: file.keyId, expectedMs, warmMs })
    waitingByKey.set(file.keyId, (waitingByKey.get(file.keyId) ?? 0) + 1)
    pump()
  }
  if (run.session !== true) {
    draining = true
    pump()
  }
  if (run.abortAtMs !== undefined) {
    schedule(run.abortAtMs, () => {
      aborted = true
      wall = now
      for (const event of rechecks.values()) event.cancelled = true
      rechecks.clear()
      unresolved -= waiters.length
      waiters.splice(0)
      waitingByKey.clear()
      for (const [slot, event] of running) {
        if (event !== undefined) event.cancelled = true
        unresolved--
        slot.busySince = undefined
        slot.state = 'idle'
        pool.slots.delete(slot)
      }
      running.clear()
    })
  }
  while (events.length > 0) {
    const event = events.shift() as Event
    if (event.cancelled) continue
    now = event.at
    event.fire()
    notePeak()
    if (unresolved === 0 && run.session === true) break
  }
  if (unresolved !== 0 && !aborted)
    throw new Error(`the model stalled with ${unresolved} files left`)

  const startCost = new Map(
    run.keys.map(({ keyId }) => [keyId, recordedStartCost(state, keyId, rules)]),
  )
  return {
    order: queue.map((file) => file.path),
    plan,
    spawns,
    starts,
    wall,
    startCost,
    samples,
    peakWorkers,
  }
}

/**
 * The best wall a run of `order` could have on one key: for each worker count from 1 to
 * `maxWorkers`, every worker spawned at 0, each free worker taking the next file (its first one
 * with the key's cold start), with the files' true times; the least of those walls.
 */
export function oracleWall(
  order: readonly ModelFile[],
  key: ModelKey,
  maxWorkers: number,
  overheadMs: number,
): number {
  let best = Number.POSITIVE_INFINITY
  for (let workers = 1; workers <= maxWorkers; workers++) {
    const free = new Array<number>(workers).fill(key.readyMs)
    const used = new Array<boolean>(workers).fill(false)
    for (const file of order) {
      let soonest = 0
      for (let worker = 1; worker < workers; worker++) {
        if ((free[worker] as number) < (free[soonest] as number)) soonest = worker
      }
      const cold = used[soonest] === true ? 0 : key.coldMs
      used[soonest] = true
      free[soonest] = (free[soonest] as number) + file.warmMs + cold + overheadMs
    }
    best = Math.min(best, Math.max(...free))
  }
  return best
}

/** A model scenario: its keys, its files and the cap they share. */
export interface ModelScenario {
  readonly keys: readonly ModelKey[]
  readonly files: readonly ModelFile[]
  readonly maxWorkers: number
}

/** A standard normal draw from `random` (Box-Muller). */
function normal(random: () => number): number {
  const u = 1 - random()
  const v = random()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

/** `count` files of `keyId` with warm times `clamp(round(base * e^(0.5 N)), low, high)`, seeded. */
export function shortFiles(
  keyId: string,
  prefix: string,
  count: number,
  seed: number,
  base: number,
  low: number,
  high: number,
): ModelFile[] {
  const random = seededRandom(seed)
  return Array.from({ length: count }, (_, index) => {
    const warmMs = Math.min(high, Math.max(low, Math.round(base * Math.exp(0.5 * normal(random)))))
    return {
      path: `${prefix}${String(index).padStart(3, '0')}.test.ts`,
      keyId,
      warmMs,
      sizeBytes: warmMs * 40,
    }
  })
}

/**
 * Scenario (a), a large per-worker cold start: one key (ready in 150 ms, a cold start of 700 ms),
 * 200 short files, a cap of 12.
 */
export function coldStartScenario(): ModelScenario {
  return {
    keys: [{ keyId: 'k1', readyMs: 150, coldMs: 700 }],
    files: shortFiles('k1', 'a', 200, 301, 6, 1, 40),
    maxWorkers: 12,
  }
}
