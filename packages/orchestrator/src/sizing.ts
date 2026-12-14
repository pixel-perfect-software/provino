// How many workers a run starts (D301): pure rules over numbers, read by `pool.ts` (the ramp, its
// growth, the start costs it measures) and `run.ts` (the plan). The clock reads and the counting
// of workers stay in the pool.

/**
 * Tolerance of the sizing rule: a worker count within this fraction of the best predicted wall is as
 * good as the best, so the smaller count wins.
 */
const TOLERANCE_FRACTION = 0.05

/** The same tolerance as a floor in ms, for short runs where 5% is noise. */
const TOLERANCE_FLOOR_MS = 100

/** Workers a run with no history starts with, before the ramp adds any. */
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
 * costs on this machine in ms. `undefined` (the pool ramps) when there is nothing to plan from: no
 * work, or a total or longest that is not a finite number (a corrupt or overflowing history). A cap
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
 * the cap the keys share. A key with no start cost or nothing to plan from is left out: it ramps.
 * @internal
 */
export function plannedPerKey(
  files: Iterable<{ readonly keyId: string; readonly predictedMs: number | undefined }>,
  startCostOf: (keyId: string) => number | undefined,
  maxWorkers: number,
): Map<string, number> {
  const byKey = new Map<string, (number | undefined)[]>()
  for (const { keyId, predictedMs } of files) {
    const times = byKey.get(keyId)
    if (times === undefined) byKey.set(keyId, [predictedMs])
    else times.push(predictedMs)
  }
  const plans = new Map<string, number>()
  for (const [keyId, times] of byKey) {
    const startCost = startCostOf(keyId)
    if (startCost === undefined) continue
    const work = predictedWork(times)
    if (work === undefined) continue
    const planned = plannedWorkers({ ...work, startCost, maxWorkers })
    if (planned !== undefined) plans.set(keyId, planned)
  }
  return plans
}

/**
 * The ramp's one-more rule: whether the waiting work per live worker (`backlogMs / live`) is over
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
 * The workers a run with no history starts with: `min(files, 2, maxWorkers)`, so a small run never
 * pays for a worker it won't use and the ramp can grow from there.
 * @internal
 */
export function initialWorkers(files: number, maxWorkers: number): number {
  return Math.max(0, Math.min(files, RAMP_START, Math.floor(maxWorkers)))
}

/**
 * One start cost sample, in ms: spawn to ready (`readyMs`), plus how far the worker's first file
 * (`fileMs`) ran over its predicted time (`expectedMs`; none: nothing added).
 * @internal
 */
export function startCostSample(
  readyMs: number,
  fileMs: number,
  expectedMs: number | undefined,
): number {
  return readyMs + (expectedMs === undefined ? 0 : Math.max(0, fileMs - expectedMs))
}

/**
 * A worker key's start cost samples in one run, each list ascending: `whole` once a worker's first
 * file is done (`startCostSample`), `ready` (spawn to ready) as each worker starts.
 * @internal
 */
export interface KeyStartCosts {
  readonly whole: readonly number[]
  readonly ready: readonly number[]
}

/**
 * A key's start cost: the median of its whole samples, else of its ready ones, else unknown.
 * @internal
 */
export function keyStartCost(costs: KeyStartCosts): number | undefined {
  return medianSorted(costs.whole) ?? medianSorted(costs.ready)
}

/**
 * A worker of a key busy on a file: how long it has been on it, and the file's predicted time.
 * @internal
 */
export interface BusyWorker {
  readonly elapsedMs: number
  readonly expectedMs: number | undefined
}

/**
 * Whether a key's busy workers have outgrown their count, so a waiting file is better served by a
 * new worker: every one of them has been on its file longer than `startCostMs` (a new one would be
 * ready before any of them is likely to be free), or one file has run past its predicted time by
 * more than `startCostMs` (the history, or a plan made from it, was wrong). Never with no busy
 * worker or an unknown start cost.
 * @internal
 */
export function outgrown(busy: readonly BusyWorker[], startCostMs: number): boolean {
  if (busy.length === 0 || !isMs(startCostMs)) return false
  if (busy.every((worker) => worker.elapsedMs > startCostMs)) return true
  return busy.some(
    (worker) =>
      worker.expectedMs !== undefined && worker.elapsedMs - worker.expectedMs > startCostMs,
  )
}

/**
 * How long from now until `outgrown` holds, if nothing changes: just past the earlier of the
 * newest file passing `startCostMs` and a file passing its predicted time by it. `undefined` with
 * no busy worker or an unknown start cost.
 * @internal
 */
export function msUntilOutgrown(
  busy: readonly BusyWorker[],
  startCostMs: number,
): number | undefined {
  if (busy.length === 0 || !isMs(startCostMs)) return undefined
  let newest = Number.POSITIVE_INFINITY
  let soonest = Number.POSITIVE_INFINITY
  for (const { elapsedMs, expectedMs } of busy) {
    newest = Math.min(newest, elapsedMs)
    if (expectedMs !== undefined) soonest = Math.min(soonest, expectedMs + startCostMs - elapsedMs)
  }
  return Math.max(0, Math.min(startCostMs - newest, soonest)) + 1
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
