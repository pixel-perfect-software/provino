// How many workers a run starts (D301): pure rules over numbers, read by `pool.ts` (the ramp, its
// growth, the start costs it measures) and `run.ts` (the plan). The clock reads and the counting
// of workers stay in the pool.
import type { FileHistory } from '@provino/types'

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
 * (`fileMs`) ran over `baselineMs`, what a file of the key takes once a worker is warm (the
 * median of the key's files that were not a worker's first; none: nothing added). A file's own
 * history is no baseline: a history recorded from a worker's first file holds a cold start too.
 * @internal
 */
export function startCostSample(
  readyMs: number,
  fileMs: number,
  baselineMs: number | undefined,
): number {
  return readyMs + (baselineMs === undefined ? 0 : Math.max(0, fileMs - baselineMs))
}

/**
 * A worker's first file done before any other file of its key had ended: its start cost waits for
 * a warm file of the key to measure the first file against. `tag` is the caller's.
 * @internal
 */
export interface HeldStartCost<T> {
  readonly readyMs: number
  readonly fileMs: number
  /** The first file's predicted time, used only when no warm file of the key ever ends (`settle`). */
  readonly expectedMs: number | undefined
  readonly tag: T
}

/**
 * A start cost sample worked out, with the tag of the first file it came from.
 * @internal
 */
export interface ResolvedStartCost<T> {
  readonly ms: number
  readonly tag: T
}

/**
 * One worker key's start cost samples over a run: each worker's first file is measured against the
 * median of the key's other files (`startCostSample`), held until one of them has ended.
 * @internal
 */
export interface KeyStartCostSamples<T> {
  /** A worker's first file ended: its sample now, when a warm file of the key has ended, else none (held). */
  first(sample: HeldStartCost<T>): ResolvedStartCost<T>[]
  /** A file that was not a worker's first ended in `fileMs`: the samples it lets go. */
  other(fileMs: number): ResolvedStartCost<T>[]
  /** Works out every sample still held, with what is known (`settledStartCost`), and lets them go. */
  settle(): ResolvedStartCost<T>[]
  /** How many samples are held. */
  readonly held: number
}

/**
 * A held sample no warm file of its key ever came for (every worker of the key ran one file): the
 * cold start can't be told from the file's own work, so the file's predicted time stands in for
 * that work (the overrun over it), and with none the whole first file counts. It errs towards a
 * start cost that holds the cold start, which a run can only overrate by one file's work.
 * @internal
 */
export function settledStartCost(sample: Omit<HeldStartCost<unknown>, 'tag'>): number {
  const { readyMs, fileMs, expectedMs } = sample
  return readyMs + (expectedMs === undefined ? fileMs : Math.max(0, fileMs - expectedMs))
}

/**
 * A new `KeyStartCostSamples` for one worker key.
 * @internal
 */
export function keyStartCostSamples<T>(): KeyStartCostSamples<T> {
  /** The times of the key's files that were not a worker's first, ascending. */
  const warm: number[] = []
  let held: HeldStartCost<T>[] = []
  const resolve = (sample: HeldStartCost<T>, baselineMs: number): ResolvedStartCost<T> => ({
    ms: startCostSample(sample.readyMs, sample.fileMs, baselineMs),
    tag: sample.tag,
  })
  return {
    first(sample) {
      const baselineMs = medianSorted(warm)
      if (baselineMs !== undefined) return [resolve(sample, baselineMs)]
      held.push(sample)
      return []
    },
    other(fileMs) {
      insertSorted(warm, fileMs)
      if (held.length === 0) return []
      const baselineMs = medianSorted(warm) as number
      const resolved = held.map((sample) => resolve(sample, baselineMs))
      held = []
      return resolved
    },
    settle() {
      const resolved = held.map((sample) => ({ ms: settledStartCost(sample), tag: sample.tag }))
      held = []
      return resolved
    },
    get held() {
      return held.length
    },
  }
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
 * A key's start cost: the median of its whole samples this run, else the one recorded before
 * (`recordedMs`), else the median of its ready samples, else unknown. Spawn to ready alone leaves
 * out the first file's cold start, so it stands in only when nothing better is known: while a
 * run's first samples are held, the recorded cost (which holds the cold start) is the better one.
 * @internal
 */
export function keyStartCost(costs: KeyStartCosts, recordedMs?: number): number | undefined {
  return (
    medianSorted(costs.whole) ??
    (isMs(recordedMs) ? recordedMs : undefined) ??
    medianSorted(costs.ready)
  )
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
 * A file's predicted time for the plan and the growth, in ms: its history when that is a whole,
 * warm run of the file, else its time in the timings file (`timingsMs`), else none. A history
 * from a partial run, of a failed file or from a worker's first file (`FileHistory.first`, which
 * holds that worker's cold start) is no such time: it still orders the next run, but the file
 * counts as the median of its key, as one with no history does.
 * @internal
 */
export function predictedMsOf(
  history: FileHistory | undefined,
  timingsMs: number | undefined,
): number | undefined {
  const usable =
    history !== undefined && !history.failed && history.partial !== true && history.first !== true
      ? history.durationMs
      : undefined
  return usable ?? timingsMs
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
