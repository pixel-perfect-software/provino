// How many workers a run starts (D301). Pure rules over numbers; the pool reads them. Every number
// here is a prediction from this machine's own history (the results cache's file times and a start
// cost the pool measured), never a constant carried over from another machine.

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
 * The predicted wall time of a run on `workers` workers: the start cost, then the longer of the
 * longest file and the work shared evenly. A prediction from this machine's history.
 * @internal
 */
function predictedWall(workers: number, total: number, longest: number, startCost: number): number {
  return startCost + Math.max(longest, total / workers)
}

/**
 * The worker count for a run whose files have history: the smallest `w` in 1..`maxWorkers` whose
 * predicted wall `startCost + max(longest, total / w)` is within max(5%, 100 ms) of the best.
 * `total` and `longest` are the files' predicted times in ms, `startCost` is this machine's
 * measured cost of starting a worker in ms. Every number is a prediction from this machine's
 * history. Degenerate input never throws: no work or a cap of 1 gives 1, and an unknown (not finite
 * or negative) start cost sizes nothing and gives the cap, as a run with no sizing does.
 * @internal
 */
export function plannedWorkers(input: {
  readonly total: number
  readonly longest: number
  readonly startCost: number
  readonly maxWorkers: number
}): number {
  const cap = Math.max(1, Math.floor(input.maxWorkers))
  if (cap === 1) return 1
  const { total, longest, startCost } = input
  if (!Number.isFinite(startCost) || startCost < 0) return cap
  if (!Number.isFinite(total) || !Number.isFinite(longest) || total <= 0) return 1
  const best = predictedWall(cap, total, longest, startCost)
  const tolerance = Math.max(best * TOLERANCE_FRACTION, TOLERANCE_FLOOR_MS)
  for (let workers = 1; workers < cap; workers++) {
    if (predictedWall(workers, total, longest, startCost) <= best + tolerance) return workers
  }
  return cap
}

/**
 * The ramp for a run with no history: whether the pool starts one more worker now. True only when
 * a file waits, no worker is idle or starting, fewer than `maxWorkers` are live, and the waiting
 * work per live worker (`backlogMs / live`) is over the start cost `startCostMs` this run measured;
 * with no live worker it starts one. Every number is a prediction from this machine's history.
 * @internal
 */
export function shouldStartAnother(input: {
  readonly waiting: number
  readonly idle: number
  readonly starting: number
  readonly live: number
  readonly maxWorkers: number
  readonly backlogMs: number
  readonly startCostMs: number
}): boolean {
  const { waiting, idle, starting, live, maxWorkers, backlogMs, startCostMs } = input
  if (waiting <= 0 || idle > 0 || starting > 0 || live >= maxWorkers) return false
  if (live <= 0) return true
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
 * The median of a non-empty list of numbers.
 * @internal
 */
export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  const high = sorted[middle] as number
  return sorted.length % 2 === 1 ? high : ((sorted[middle - 1] as number) + high) / 2
}

/**
 * The total (T) and longest (L) predicted time of a run's files from their history durations in
 * ms, one entry per file, `undefined` for a file with none. A file with no history counts as the
 * median of the known ones; a value that is not a finite number of at least 0 counts as unknown.
 * Returns `undefined` when history is unusable: no files, or none with a duration. Every number is
 * a prediction from this machine's history.
 * @internal
 */
export function predictedWork(
  durations: readonly (number | undefined)[],
): { readonly total: number; readonly longest: number } | undefined {
  const known = durations.filter(
    (ms): ms is number => ms !== undefined && Number.isFinite(ms) && ms >= 0,
  )
  if (known.length === 0) return undefined
  const fill = median(known)
  let total = 0
  let longest = 0
  for (const ms of durations) {
    const value = ms !== undefined && Number.isFinite(ms) && ms >= 0 ? ms : fill
    total += value
    if (value > longest) longest = value
  }
  return { total, longest }
}
