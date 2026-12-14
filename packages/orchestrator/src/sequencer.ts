// T9.6's order: Jest's `TestSequencer.sort` (jest-test-sequencer), with a total order, and the
// shard (`shard.ts`).
import type { FileHistory, ScheduleInput, Sequencer, ShardFallback } from '@provino/types'
import { byPathThenProject, shardInputs } from './shard.ts'
import { orderTime } from './sizing.ts'

/**
 * Options for `createHistorySequencer`.
 * @public
 */
export interface HistorySequencerOptions {
  /**
   * Whether files with no history run before the ones that have it (`orchestrator.sequence
   * .unknownFirst`; Jest runs them first). Either way, files with no history go largest first.
   */
  readonly unknownFirst: boolean
  /**
   * How `shard` splits the files when none has a time (`orchestrator.shard.fallback`). With a time
   * for any file, every dialect cuts contiguous slices of the path-sorted files by predicted time.
   */
  readonly shardFallback: ShardFallback
}

/**
 * Jest's order, made deterministic. A file sorts earlier when:
 *
 * 1. its last run failed;
 * 2. it has no history (with `unknownFirst`; with it off, the files that have history go first);
 * 3. among files with no history, it is the larger one (bytes: big files tend to take longer);
 * 4. among files with history, its last run took longer (longest first keeps workers busy to the
 *    end). A file with `coldStartMs` set (a number, or `null`) is timed without a worker's cold
 *    start instead: its warm time, else its last duration less `coldStartMs`;
 * 5. finally, its path sorts first (then its project). Jest's comparator has no such step, so
 *    equal files fall wherever the engine's sort leaves them; here they never do.
 *
 * Then, while no cold start is learned (`coldStartMs` is `null`), the file with the longest warm
 * time among those that did not fail moves to right after the failed files: as a worker's first
 * file, its time pairs with its warm time, which is how a cold start is learned. One file per
 * `sort`. Without `coldStartMs` the order is the one above, unchanged.
 *
 * `sort` returns a new array. `shard` is `sha1Shard` (Jest's split) or `sliceShard` (path order,
 * contiguous cuts by predicted time; by file count when no file has a time), as the options say.
 * It is pure in its arguments: the same files, shard and timings give the same files on every
 * machine.
 * @public
 */
export function createHistorySequencer(options: HistorySequencerOptions): Sequencer {
  const { unknownFirst, shardFallback } = options
  return {
    sort(files) {
      const sorted = files.toSorted((a, b) => {
        const failedA = a.history?.failed === true
        const failedB = b.history?.failed === true
        if (failedA !== failedB) return failedA ? -1 : 1
        const timedA = a.history !== undefined
        const timedB = b.history !== undefined
        // `timedA === unknownFirst` is "A is on the side that goes later".
        if (timedA !== timedB) return timedA === unknownFirst ? 1 : -1
        if (a.history !== undefined && b.history !== undefined) {
          const timeA = timeOf(a, a.history)
          const timeB = timeOf(b, b.history)
          if (timeA !== timeB) return timeA < timeB ? 1 : -1
        } else if (a.sizeBytes !== b.sizeBytes) {
          return a.sizeBytes < b.sizeBytes ? 1 : -1
        }
        return byPathThenProject(a, b)
      })
      return withPairingFirst(sorted)
    },
    shard: (files, shard) => shardInputs(files, shard, shardFallback),
  }
}

/** The time `file` is ordered by among files with history: step 4 of `createHistorySequencer`. */
function timeOf(file: ScheduleInput, history: FileHistory): number {
  return file.coldStartMs === undefined ? history.durationMs : orderTime(history, file.coldStartMs)
}

/**
 * `sorted` with the file that can teach a key its cold start moved to right after the failed
 * files: of the files that did not fail and whose key has learned none (`coldStartMs` `null`), the
 * one with the longest warm time (ties: the path). `sorted` itself when there is none.
 */
function withPairingFirst(sorted: ScheduleInput[]): ScheduleInput[] {
  let failed = 0
  let pick: number | undefined
  for (const [at, file] of sorted.entries()) {
    const { history } = file
    if (history?.failed === true) {
      failed++
      continue
    }
    if (file.coldStartMs !== null || history?.warmMs === undefined) continue
    const best = pick === undefined ? undefined : sorted[pick]
    const bestWarm = best?.history?.warmMs
    if (
      best === undefined ||
      bestWarm === undefined ||
      history.warmMs > bestWarm ||
      (history.warmMs === bestWarm && byPathThenProject(file, best) < 0)
    ) {
      pick = at
    }
  }
  if (pick === undefined || pick === failed) return sorted
  const [moved] = sorted.splice(pick, 1)
  if (moved !== undefined) sorted.splice(failed, 0, moved)
  return sorted
}
