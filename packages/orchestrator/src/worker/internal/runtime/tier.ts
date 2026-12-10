// The tier a worker's files run at, fixed once per worker as it starts (B31): `process` is the
// pool's business (a worker per file), and its one file runs as `registry`, or as `realm` when its
// project's tier is `realm` (`WorkerInit.processFileTier`). `none` and `registry` are read here
// once; no file asks again.
import type { IsolationTier, WorkerInit } from '@provino/types'

/**
 * The file registry tier of a worker started with `init`.
 * @internal
 */
export function fileTierOf(
  init: Pick<WorkerInit, 'isolation' | 'processFileTier'>,
): Exclude<IsolationTier, 'process'> {
  if (init.isolation !== 'process') return init.isolation
  return init.processFileTier ?? 'registry'
}
