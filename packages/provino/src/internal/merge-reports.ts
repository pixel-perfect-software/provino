// `--merge-reports` (T9.8): the blob reports of the shards of one run, played through the run's
// reporters as one run, with the coverage finished from every shard's raw takes. No test runs.
import { resolve } from 'node:path'
import type { ResolvedProject } from '@provino/config'
import { loadFinishCoverage, type RunCoverageHooks } from '@provino/orchestrator'
import type { BlobMerge } from '@provino/reporters/blob'
import type { ReporterBus, RunSummary } from '@provino/types'
import { realPathOr } from './real-path.ts'
import { UsageError } from './usage-error.ts'
import { packageVersion } from './version.ts'

/**
 * Reads and checks the blobs in `directory` (relative to `cwd`): the shards of one run, written by
 * this Provino. A set that is not is a `UsageError` saying why.
 * @internal
 */
export async function loadMerge(directory: string, cwd: string): Promise<BlobMerge> {
  // A chunk of its own in the bundle: this file sits in the coordinator's, which every run loads.
  const { BlobError, mergeBlobs, readBlobDirectory } = await import('@provino/reporters/blob')
  try {
    return mergeBlobs(await readBlobDirectory(resolve(cwd, directory)), packageVersion())
  } catch (error) {
    if (error instanceof BlobError) throw new UsageError(`--merge-reports: ${error.message}`)
    throw error
  }
}

/** A path as the file system has it (a symlinked root resolved), else as given, made absolute. */
function real(path: string): string {
  return realPathOr(path, resolve(path))
}

/**
 * Plays `merge` through `bus` and ends it with the summary one unsharded run would have: the
 * shards' files, snapshots and errors, and, when the run collects coverage (`hooks`), the coverage
 * of every shard's takes with the run's thresholds. Blobs that hold coverage merged without it, or
 * coverage asked of blobs that hold none, are a `UsageError`: either would pass a run whose
 * thresholds were never checked.
 * @internal
 */
export async function playMerge(options: {
  readonly merge: BlobMerge
  readonly bus: ReporterBus
  readonly projects: readonly ResolvedProject[]
  /** The run's root: the shards' coverage paths are absolute, so the blobs must come from the same one. */
  readonly root: string
  readonly hooks: RunCoverageHooks | undefined
}): Promise<RunSummary> {
  const { merge, hooks, projects } = options
  if (hooks !== undefined && !merge.coverage) {
    throw new UsageError(
      '--merge-reports: coverage is on, but the blobs hold none: run the shards with coverage on',
    )
  }
  if (hooks === undefined && merge.coverage) {
    throw new UsageError(
      '--merge-reports: the shards collected coverage, but this merge has coverage off, so no report would be written and no threshold checked: merge with coverage on (--coverage, or the config)',
    )
  }
  if (
    hooks !== undefined &&
    merge.takes.length > 0 &&
    real(merge.info.root) !== real(options.root)
  ) {
    throw new UsageError(
      `--merge-reports: the shards ran in ${merge.info.root} and coverage records absolute paths: merge from a checkout at the same path (this one is ${options.root})`,
    )
  }
  await merge.play(options.bus)
  let summary = merge.summary
  // A run a signal ended reports no coverage, as an interrupted run does.
  if (hooks !== undefined && (summary.reason === 'passed' || summary.reason === 'failed')) {
    const ran = new Set(merge.files.map((file) => file.projectIndex ?? 0))
    const covered = projects.filter((_, index) => ran.has(index))
    const { finishCoverage } = await loadFinishCoverage()
    const finished = await finishCoverage(
      { entries: merge.takes },
      covered,
      hooks,
      covered[0] ?? projects[0],
    )
    summary = {
      ...summary,
      reason: finished.thresholdFailures.length > 0 ? 'failed' : summary.reason,
      coverage: finished,
    }
  }
  await options.bus.emit('run:end', summary)
  return summary
}
