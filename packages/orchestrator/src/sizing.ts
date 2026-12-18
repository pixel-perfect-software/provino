// How many workers a run starts (D301): pure rules over numbers, read by `pool.ts` (the cold start,
// a session's ramp, growth, the start costs it measures), `run.ts` (the plan, the predicted times, the warm times it
// records), `sequencer.ts` (the order by warm time and the file moved first to pair), `cache.ts`
// (a key's recorded start cost) and the model `sizing-model.ts`. The clock reads and the counting
// of workers stay in the pool.
import type { FileHistory } from '@provino/types'

/**
 * Tolerance of the sizing rule: a worker count within this fraction of the best predicted wall is as
 * good as the best, so the smaller count wins.
 */
const TOLERANCE_FRACTION = 0.05

/** The same tolerance as a floor in ms, for short runs where 5% is noise. */
const TOLERANCE_FLOOR_MS = 100

/** Workers a watch session's run starts with, before the ramp adds any. */
const RAMP_START = 2

/**
 * Whether `value` is a time in ms: a finite number of at least 0.
 * @internal
 */
export function isMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/**
 * Puts `value` into the ascending list `sorted`, after any equal values: a binary search, so a
 * list kept this way gives its median in one read.
 * @internal
 */
export function insertSorted(sorted: number[], value: number): void {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const middle = (low + high) >> 1
    if ((sorted[middle] as number) <= value) low = middle + 1
    else high = middle
  }
  sorted.splice(low, 0, value)
}

/**
 * The median of an ascending list, `undefined` for an empty one.
 * @internal
 */
export function medianSorted(sorted: readonly number[]): number | undefined {
  if (sorted.length === 0) return undefined
  const middle = sorted.length >> 1
  const high = sorted[middle] as number
  return sorted.length % 2 === 1 ? high : ((sorted[middle - 1] as number) + high) / 2
}

/**
 * The median of a list in any order (left as it is), `undefined` for an empty one.
 * @internal
 */
export function median(values: readonly number[]): number | undefined {
  return medianSorted([...values].sort((a, b) => a - b))
}

/** The predicted wall time of a run on `workers` workers: the start cost, then the longer of the longest file and the work shared evenly. */
function predictedWall(workers: number, total: number, longest: number, startCost: number): number {
  return startCost + Math.max(longest, total / workers)
}

/**
 * The worker count for a run whose files have history: the smallest `w` in 1..`maxWorkers` whose
 * predicted wall `startCost + max(longest, total / w)` is within max(5%, 100 ms) of the best.
 * `total` and `longest` are the files' predicted times in ms, `startCost` what starting a worker
 * costs on this machine in ms. `undefined` (the key is unplanned: it cold-starts, or ramps in a
 * watch session) when there is nothing to plan from: no work, or a total or longest that is not a finite number (a corrupt or overflowing history). A cap
 * of 1 gives 1, and an unknown (not finite or negative) start cost gives the cap.
 * @internal
 */
export function plannedWorkers(input: {
  readonly total: number
  readonly longest: number
  readonly startCost: number
  readonly maxWorkers: number
}): number | undefined {
  const { total, longest, startCost } = input
  if (!isMs(total) || !isMs(longest) || total === 0) return undefined
  const cap = Math.max(1, Math.floor(input.maxWorkers))
  if (cap === 1) return 1
  if (!isMs(startCost)) return cap
  const best = predictedWall(cap, total, longest, startCost)
  const tolerance = Math.max(best * TOLERANCE_FRACTION, TOLERANCE_FLOOR_MS)
  for (let workers = 1; workers < cap; workers++) {
    if (predictedWall(workers, total, longest, startCost) <= best + tolerance) return workers
  }
  return cap
}

/**
 * The plan of each worker key, from its own files' predicted times (`predictedMs`, `undefined` for
 * a file with no usable history) and its own start cost (`startCostOf`), each within `maxWorkers`,
 * the cap the keys share. A key with no start cost or nothing to plan from is left out: it is
 * unplanned.
 * A key in `learning` (`learnsColdStart`) plans one worker more, so the file the order moved
 * first to pair with its warm time doesn't push a long file off a first worker.
 * @internal
 */
export function plannedPerKey(
  files: Iterable<{ readonly keyId: string; readonly predictedMs: number | undefined }>,
  startCostOf: (keyId: string) => number | undefined,
  maxWorkers: number,
  learning?: ReadonlySet<string>,
): Map<string, number> {
  const byKey = new Map<string, (number | undefined)[]>()
  for (const { keyId, predictedMs } of files) {
    const times = byKey.get(keyId)
    if (times === undefined) byKey.set(keyId, [predictedMs])
    else times.push(predictedMs)
  }
  const cap = Math.max(1, Math.floor(maxWorkers))
  const plans = new Map<string, number>()
  for (const [keyId, times] of byKey) {
    const startCost = startCostOf(keyId)
    if (startCost === undefined) continue
    const work = predictedWork(times)
    if (work === undefined) continue
    const planned = plannedWorkers({ ...work, startCost, maxWorkers })
    if (planned === undefined) continue
    // The file the order moved up to learn the key's cold start takes a worker of its own.
    const extra = learning?.has(keyId) === true ? 1 : 0
    plans.set(keyId, Math.min(cap, planned + extra))
  }
  return plans
}

/**
 * The one-more rule for an unplanned key: whether the waiting work per live worker (`backlogMs / live`) is over
 * what starting a worker costs (`startCostMs`; not a finite number: unknown, so no). With no live
 * worker it starts one. The pool asks only when a file waits and no worker of its key is idle or
 * starting, below the cap.
 * @internal
 */
export function shouldStartAnother(input: {
  readonly live: number
  readonly backlogMs: number
  readonly startCostMs: number
}): boolean {
  const { live, backlogMs, startCostMs } = input
  if (live <= 0) return true
  if (!isMs(startCostMs)) return false
  return backlogMs / live > startCostMs
}

/**
 * The workers an unplanned key starts with. A run with no history cold-starts: `min(files,
 * maxWorkers)`, as Jest does, since waiting for the backlog to grow the pool leaves cores idle
 * early on; a small run still pays only for the workers it can use. A watch session's run
 * (`ramp`) keeps the ramp's start instead, `min(files, 2, maxWorkers)`: its workers are warm and a
 * rerun is small. The one-more rule can add workers later, up to the cap, when files turn out
 * longer than the pool had.
 * @internal
 */
export function initialWorkers(files: number, maxWorkers: number, ramp: boolean): number {
  const cap = Math.floor(maxWorkers)
  return Math.max(0, Math.min(files, ramp ? RAMP_START : cap, cap))
}

/**
 * A worker of a key busy on a file: how long it has been on it, the file's predicted time, and, on
 * the worker's first file, the cold start the key is known to add to it (`coldMs`), which is part
 * of the time that file is predicted to take there. A file with no predicted time is credited no
 * cold start: it counts by how long it has run.
 * @internal
 */
export interface BusyWorker {
  readonly elapsedMs: number
  readonly expectedMs: number | undefined
  readonly coldMs?: number
}

/**
 * How long `worker` is predicted to stay on its file from now, in ms: its predicted time, plus the
 * cold start on a first file, less the time it has been on it (below 0: past it). `undefined` for a
 * file with no predicted time.
 */
function timeLeftMs(worker: BusyWorker): number | undefined {
  const { expectedMs, elapsedMs, coldMs = 0 } = worker
  return expectedMs === undefined ? undefined : expectedMs + coldMs - elapsedMs
}

/**
 * Whether one busy worker is not likely to be free before a new worker would be ready: its
 * predicted time left on its file is over `startCostMs`, or, for a file with no predicted time, it
 * has been on it longer than `startCostMs` (no cold start is credited: `startCostMs` holds it).
 */
function busyPastStart(worker: BusyWorker, startCostMs: number): boolean {
  const left = timeLeftMs(worker)
  if (left !== undefined) return left > startCostMs
  return worker.elapsedMs > startCostMs
}

/**
 * Whether a key's busy workers have outgrown their count, so a waiting file is better served by a
 * new worker: every one of them is predicted to stay on its file longer than `startCostMs` (a new
 * one would be ready before any of them is likely to be free; a file with no predicted time counts
 * by how long it has run), or one file has run past its predicted time (a first file's with the
 * cold start) by more than `startCostMs` (the history, or a plan made from it, was wrong). Never
 * with no busy worker or an unknown start cost.
 * @internal
 */
export function outgrown(busy: readonly BusyWorker[], startCostMs: number): boolean {
  if (busy.length === 0 || !isMs(startCostMs)) return false
  if (busy.every((worker) => busyPastStart(worker, startCostMs))) return true
  return busy.some((worker) => {
    const left = timeLeftMs(worker)
    return left !== undefined && -left > startCostMs
  })
}

/**
 * How long from now until `outgrown` holds, if nothing changes: just past the earlier of the last
 * file with no predicted time passing `startCostMs` (while every file with one is predicted to
 * stay longer than it, which only gets less true) and a file passing its predicted time by it.
 * `undefined` with no busy worker or an unknown start cost.
 * @internal
 */
export function msUntilOutgrown(
  busy: readonly BusyWorker[],
  startCostMs: number,
): number | undefined {
  if (busy.length === 0 || !isMs(startCostMs)) return undefined
  // The first clause holds once the last file with no predicted time passes the start cost, if
  // every file with one is still predicted to stay longer than the start cost by then.
  let latest = Number.NEGATIVE_INFINITY
  let leastLeft = Number.POSITIVE_INFINITY
  let soonest = Number.POSITIVE_INFINITY
  for (const worker of busy) {
    const left = timeLeftMs(worker)
    if (left === undefined) {
      latest = Math.max(latest, startCostMs - worker.elapsedMs)
      continue
    }
    leastLeft = Math.min(leastLeft, left)
    soonest = Math.min(soonest, left + startCostMs)
  }
  const from = Math.max(0, latest)
  const first = from < leastLeft - startCostMs ? from : Number.POSITIVE_INFINITY
  return Math.max(0, Math.min(first, soonest)) + 1
}

/**
 * What `busyWorkers` reads of a live worker: since when it has been on its file (`undefined`:
 * idle), that file's predicted time, and its spawn to ready while that file is its first
 * (`undefined` once a first file is done).
 * @internal
 */
export interface BusySlot {
  readonly busySince: number | undefined
  readonly expectedMs: number | undefined
  readonly readyMs: number | undefined
}

/**
 * A key's live workers as `startDecision` reads them, at the time `at`: how many are live, the
 * busy ones (`BusyWorker`; a first file with a predicted time carries the key's cold start,
 * `coldStartMs`, asked once and only then), and the longest a worker past its first file has been
 * on its current one. The pool and the model build their lists here, so they can't drift apart.
 * @internal
 */
export function busyWorkers(
  slots: Iterable<BusySlot>,
  at: number,
  coldStartMs: () => number | undefined,
): { readonly live: number; readonly busy: BusyWorker[]; readonly warmLongestMs: number } {
  let live = 0
  let warmLongestMs = 0
  let coldMs: number | undefined
  let coldAsked = false
  const busy: BusyWorker[] = []
  for (const { busySince, expectedMs, readyMs } of slots) {
    live++
    if (busySince === undefined) continue
    const elapsedMs = at - busySince
    if (readyMs === undefined) {
      busy.push({ elapsedMs, expectedMs })
      warmLongestMs = Math.max(warmLongestMs, elapsedMs)
      continue
    }
    // A first file is predicted to take the key's cold start on top; one with no prediction isn't.
    if (expectedMs !== undefined && !coldAsked) {
      coldAsked = true
      coldMs = coldStartMs()
    }
    busy.push(
      expectedMs === undefined || coldMs === undefined
        ? { elapsedMs, expectedMs }
        : { elapsedMs, expectedMs, coldMs },
    )
  }
  return { live, busy, warmLongestMs }
}

/**
 * The total (T) and longest (L) predicted time of a run's files, one entry per file in ms,
 * `undefined` for a file with none. A file with none counts as the median of the known ones; a
 * value that is not a time (`isMs`) counts as unknown. `undefined` when no file has a time.
 * @internal
 */
export function predictedWork(
  durations: readonly (number | undefined)[],
): { readonly total: number; readonly longest: number } | undefined {
  const fill = median(durations.filter(isMs))
  if (fill === undefined) return undefined
  let total = 0
  let longest = 0
  for (const ms of durations) {
    const value = isMs(ms) ? ms : fill
    total += value
    if (value > longest) longest = value
  }
  return { total, longest }
}

/**
 * One start cost sample of a worker, in ms, taken when its first file is done: spawn to ready
 * (`readyMs`), and the cold start that file showed over its own warm time (`coldMs`; only when
 * the file has a warm time to pair it with).
 * @public
 */
export interface StartCostSample {
  readonly readyMs: number
  readonly coldMs?: number
}

/**
 * A worker key's start cost on this machine, in ms: the median spawn to ready (`readyMs`) and the
 * median cold start (`coldMs`; none when no sample paired a first file with its warm time).
 * @public
 */
export interface StartCost {
  readonly readyMs: number
  readonly coldMs?: number
}

/**
 * A cold start sample: how far a worker's first file (`firstMs`) ran over that same file's warm
 * time (`warmMs`), never below 0. `undefined` when either is not a time (`isMs`): no pair.
 * @internal
 */
export function coldStartSample(
  firstMs: number | undefined,
  warmMs: number | undefined,
): number | undefined {
  if (!isMs(firstMs) || !isMs(warmMs)) return undefined
  return Math.max(0, firstMs - warmMs)
}

/**
 * A key's start samples in ms: spawn to ready, and paired cold starts. Within a run each list is
 * ascending (`keyStartCostMs` reads its median); the results cache keeps them oldest first.
 * @internal
 */
export interface KeyStartSamples {
  readonly ready: readonly number[]
  readonly cold: readonly number[]
}

/**
 * A key's recorded `StartCost` from its kept samples (any order): the median spawn to ready, and
 * the median cold start when any was kept. `undefined` with no spawn to ready.
 * @internal
 */
export function startCostOfSamples(
  ready: readonly number[],
  cold: readonly number[],
): StartCost | undefined {
  const readyMs = median(ready)
  if (readyMs === undefined) return undefined
  const coldMs = median(cold)
  return coldMs === undefined ? { readyMs } : { readyMs, coldMs }
}

/**
 * A key's cold start, in ms: the median of this run's paired samples (`cold`, ascending), else
 * the recorded one, else 0 (no pair yet adds nothing).
 * @internal
 */
export function keyColdStartMs(
  recorded: StartCost | undefined,
  cold: readonly number[] = [],
): number {
  return medianSorted(cold) ?? recorded?.coldMs ?? 0
}

/**
 * A key's start cost S = R + C, in ms: R the median spawn to ready of this run (`inRun`), else
 * the recorded one, C its cold start (`keyColdStartMs`). `undefined` with no R: unknown.
 * @internal
 */
export function keyStartCostMs(
  recorded: StartCost | undefined,
  inRun?: KeyStartSamples,
): number | undefined {
  const readyMs = medianSorted(inRun?.ready ?? []) ?? recorded?.readyMs
  if (readyMs === undefined) return undefined
  return readyMs + keyColdStartMs(recorded, inRun?.cold)
}

/**
 * A file's predicted time, in ms, for the plan and the growth: its warm time when it has one (or
 * its latest usable duration, when that is smaller: a stale warm time heals), else its latest
 * usable duration (not failed, not partial) less `firstFileMs` (never below 0: with no warm time
 * the duration may be a worker's first file's, which holds its cold start; without `firstFileMs`
 * it is an upper bound), else `timingMs`, else `undefined`.
 * @internal
 */
export function predictedTime(
  history: FileHistory | undefined,
  timingMs: number | undefined,
  firstFileMs?: number,
): number | undefined {
  const usable =
    history !== undefined && !history.failed && history.partial !== true
      ? history.durationMs
      : undefined
  const warmMs = history?.warmMs
  if (warmMs !== undefined) return usable === undefined ? warmMs : Math.min(warmMs, usable)
  if (usable === undefined) return timingMs
  // No warm time: the duration may be a worker's first file's, which holds the cold start.
  return isMs(firstFileMs) ? Math.max(0, usable - firstFileMs) : usable
}

/**
 * What to take off a file's recorded time when it has no warm time (`predictedTime`'s
 * `firstFileMs`): the key's recorded cold start when there is one, else its spawn to ready; none
 * with neither (the time stays as recorded, an upper bound).
 * @internal
 */
export function firstFileCostMs(recorded: StartCost | undefined): number | undefined {
  return recorded?.coldMs ?? recorded?.readyMs
}

/**
 * The time a file with history is ordered by, in ms: its warm time (or its latest duration, if
 * smaller), else its latest duration less its key's cold start (`coldStartMs`; `null`: none
 * learned, so nothing taken off).
 * @internal
 */
export function orderTime(history: FileHistory, coldStartMs: number | null | undefined): number {
  const { warmMs, durationMs } = history
  if (warmMs !== undefined) return Math.min(warmMs, durationMs)
  return Math.max(0, durationMs - (coldStartMs ?? 0))
}

/**
 * What `pairsColdStart` reads of a file.
 * @internal
 */
export interface PairingInput {
  readonly history?: FileHistory | undefined
  readonly coldStartMs?: number | null | undefined
}

/**
 * Whether `file` can teach its key the cold start: none is learned (`coldStartMs` `null`), and it
 * has a history that did not fail and a warm time (narrowed to a number) to pair its time with.
 * @internal
 */
export function pairsColdStart<File extends PairingInput>(
  file: File,
): file is File & { readonly history: FileHistory & { readonly warmMs: number } } {
  const { history } = file
  return (
    file.coldStartMs === null &&
    history !== undefined &&
    !history.failed &&
    history.warmMs !== undefined
  )
}

/**
 * Whether a key's files are still learning its cold start: one of them `pairsColdStart`, so the
 * order moves it first (the sequencer's pairing step) to run as a worker's first file.
 * @internal
 */
export function learnsColdStart(files: readonly PairingInput[]): boolean {
  return files.some(pairsColdStart)
}

/**
 * A file's next history: what the run measured, plus its warm time, which is `durationMs` when the
 * run's time is a whole warm one (`wholeWarm`: not the worker's first file, passed, every test,
 * not cut short) and the earlier warm time otherwise.
 * @internal
 */
export function nextHistory(
  previous: FileHistory | undefined,
  next: {
    readonly durationMs: number
    readonly failed: boolean
    readonly tests: number
    readonly at: number
    readonly partial: boolean
    readonly wholeWarm: boolean
  },
): FileHistory {
  const warmMs = next.wholeWarm ? next.durationMs : previous?.warmMs
  return {
    durationMs: next.durationMs,
    failed: next.failed,
    tests: next.tests,
    at: next.at,
    ...(next.partial ? { partial: true } : {}),
    ...(warmMs === undefined ? {} : { warmMs }),
  }
}

/**
 * What the pool does for a waiting file when no idle worker of its key can take it and there is
 * room under `maxWorkers`: start a worker, or hold, leaving any re-check as it is (a worker of the
 * key is still starting), or hold and set the re-check (`recheckInMs`; `undefined` clears it).
 * @internal
 */
export type StartDecision =
  | { readonly start: true }
  | { readonly start: false }
  | { readonly start: false; readonly recheckInMs: number | undefined }

/**
 * Whether a worker starts for a waiting file of a key (`PoolSizing`): always for a key with none
 * alive or starting; below the key's plan (else `initialWorkers`); and past it only with none of
 * the key starting, when `shouldStartAnother` (no plan; the file time is `medianFileMs`, else
 * `warmLongestMs`) or `outgrown` says so. A no with none starting says when `outgrown` would
 * say yes (`msUntilOutgrown`).
 *
 * An unplanned key that is not in a session (`ramp` false) cold-starts and leaves one slot for each
 * of the `others` (keys with waiting files and no worker alive or starting): its start is
 * `min(files, maxWorkers - others)`, never below 1, and it takes none of those slots later.
 * @internal
 */
export function startDecision(input: {
  readonly live: number
  readonly starting: number
  readonly waiting: number
  readonly planned: number | undefined
  readonly maxWorkers: number
  readonly busy: readonly BusyWorker[]
  readonly warmLongestMs: number
  readonly medianFileMs: number | undefined
  readonly startCostMs: number
  /** A watch session's run: an unplanned key ramps from two, and the start leaves no slot for another key. */
  readonly ramp: boolean
  /** The other keys with files waiting and no worker alive or starting. */
  readonly others: number
}): StartDecision {
  const { live, starting, waiting, planned, busy, startCostMs } = input
  if (live + starting === 0) return { start: true }
  const cap = Math.max(1, Math.floor(input.maxWorkers))
  const left = input.ramp ? 0 : Math.min(input.others, cap - 1)
  const before =
    planned ?? initialWorkers(waiting + live + starting, Math.max(1, cap - left), input.ramp)
  if (live + starting < before) return { start: true }
  if (starting > 0) return { start: false }
  // The slots left for keys with no worker are not grown into.
  if (planned === undefined && live + starting + left >= cap) return { start: false }
  if (planned === undefined) {
    // Before a file other than a worker's first has ended, a file is taken to last at least as
    // long as the one of its key a worker past its first file has been on longest.
    const fileMs = input.medianFileMs ?? input.warmLongestMs
    if (shouldStartAnother({ live, backlogMs: waiting * fileMs, startCostMs })) {
      return { start: true }
    }
  }
  if (outgrown(busy, startCostMs)) return { start: true }
  return { start: false, recheckInMs: msUntilOutgrown(busy, startCostMs) }
}
