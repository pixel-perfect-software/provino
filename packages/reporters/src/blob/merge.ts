import type {
  FileInfo,
  RawCoverage,
  ReporterBus,
  ReporterEvents,
  RunInfo,
  RunSummary,
  SnapshotRunSummary,
} from '@provino/types'
import { BlobError, type BlobEventName } from './format.ts'
import type { LoadedBlob } from './read.ts'

/**
 * The blobs of one run, merged: what an unsharded run would have told the reporters.
 * @public
 */
export interface BlobMerge {
  /** What `run:start` carries. */
  readonly info: RunInfo
  readonly files: readonly FileInfo[]
  /** Whether the shards collected coverage. */
  readonly coverage: boolean
  /** Every shard's raw coverage takes, their worker ids made apart. */
  readonly takes: readonly RawCoverage[]
  /** The run's summary without its coverage (the caller finishes that from `takes`). */
  readonly summary: RunSummary
  /** Sends `run:start` and every event of the run, shard by shard: all but `run:end`, which the caller sends. */
  play(bus: ReporterBus): Promise<void>
}

const SIGNAL_REASONS: readonly RunSummary['reason'][] = ['interrupted', 'terminated', 'hangup']

/** A blob's name for a message: its shard, else its file. */
function nameOf(blob: LoadedBlob): string {
  const shard = blob.header.info.shard
  return shard === undefined ? blob.file : `shard ${shard.index}/${shard.count} (${blob.file})`
}

function refuse(message: string): never {
  throw new BlobError('BLOB_SET', message)
}

/** Checks that `blobs` are the shards of one run, written by `version`, and returns them in shard order. */
function checked(blobs: readonly LoadedBlob[], version: string): readonly LoadedBlob[] {
  for (const blob of blobs) {
    if (blob.header.provino !== version) {
      throw new BlobError(
        'BLOB_VERSION',
        `${blob.file} was written by Provino ${blob.header.provino}, and this is Provino ${version}: merge with the version that ran the shards`,
      )
    }
  }
  const [first] = blobs
  if (first === undefined) throw new BlobError('BLOB_NONE', 'no blob reports to merge')
  const sharded = blobs.filter((blob) => blob.header.info.shard !== undefined)
  if (sharded.length > 0 && sharded.length !== blobs.length) {
    refuse('the blobs are from sharded and unsharded runs; they are not the parts of one run')
  }
  if (sharded.length === 0 && blobs.length > 1) {
    refuse(
      `${blobs.length} blobs from unsharded runs (${blobs.map((blob) => blob.file).join(', ')}): only the shards of one run (--shard i/n) can be merged`,
    )
  }
  const ordered = blobs.toSorted(
    (a, b) => (a.header.info.shard?.index ?? 0) - (b.header.info.shard?.index ?? 0),
  )
  const count = first.header.info.shard?.count
  if (count !== undefined) {
    const seen = new Map<number, LoadedBlob>()
    for (const blob of ordered) {
      const shard = blob.header.info.shard
      if (shard === undefined) continue
      if (shard.count !== count) {
        refuse(`${nameOf(blob)} is a shard of ${shard.count} but ${nameOf(first)} is of ${count}`)
      }
      const twin = seen.get(shard.index)
      if (twin !== undefined) {
        refuse(`two blobs are shard ${shard.index} of ${count}: ${twin.file} and ${blob.file}`)
      }
      seen.set(shard.index, blob)
    }
    const missing = Array.from({ length: count }, (_, at) => at + 1).filter((at) => !seen.has(at))
    if (missing.length > 0) {
      refuse(
        `the blobs are not all the shards: shard ${missing.join(', ')} of ${count} ${missing.length === 1 ? 'is' : 'are'} missing`,
      )
    }
  }
  const projects = JSON.stringify(first.header.info.projects)
  const owners = new Map<string, LoadedBlob>()
  for (const blob of ordered) {
    if (JSON.stringify(blob.header.info.projects) !== projects) {
      refuse(`${nameOf(blob)} ran other projects than ${nameOf(first)}: they are not one run`)
    }
    if (blob.header.coverage !== first.header.coverage) {
      refuse(
        `coverage was collected in ${nameOf(blob.header.coverage ? blob : first)} but not in ${nameOf(blob.header.coverage ? first : blob)}`,
      )
    }
    for (const file of blob.header.files) {
      const key = `${file.project}\0${file.runPath ?? file.path}`
      const owner = owners.get(key)
      if (owner !== undefined && owner !== blob) {
        refuse(`${file.runPath ?? file.path} is in ${nameOf(owner)} and in ${nameOf(blob)}`)
      }
      owners.set(key, blob)
    }
  }
  return ordered
}

/** The snapshot summaries as one: counters added, except the removed files, which every shard sees and counts once. */
function mergeSnapshots(parts: readonly SnapshotRunSummary[]): SnapshotRunSummary | undefined {
  const [first] = parts
  if (first === undefined) return undefined
  const counters = Object.fromEntries(Object.keys(first.counters).map((name) => [name, 0])) as {
    -readonly [K in keyof SnapshotRunSummary['counters']]: number
  }
  const removed = new Set<string>()
  let ownRemoved = 0
  for (const part of parts) {
    for (const name of Object.keys(counters) as (keyof typeof counters)[]) {
      if (name !== 'filesRemoved') counters[name] += part.counters[name]
    }
    const list = part.filesRemovedList ?? []
    ownRemoved += part.counters.filesRemoved - list.length
    for (const path of list) removed.add(path)
  }
  counters.filesRemoved = ownRemoved + removed.size
  return {
    counters,
    uncheckedKeysByFile: parts.flatMap((part) => part.uncheckedKeysByFile),
    update: first.update,
    files: [...new Set(parts.flatMap((part) => part.files))].toSorted(),
    ...(removed.size === 0 ? {} : { filesRemovedList: [...removed] }),
  }
}

function mergeSummaries(blobs: readonly LoadedBlob[]): RunSummary {
  const summaries = blobs.map((blob) => blob.summary)
  const signal = summaries.find((summary) => SIGNAL_REASONS.includes(summary.reason))
  const reason: RunSummary['reason'] =
    signal?.reason ??
    (summaries.some((summary) => summary.reason === 'failed') ? 'failed' : 'passed')
  const snapshots = mergeSnapshots(summaries.flatMap((summary) => summary.snapshots ?? []))
  const openHandles = summaries.flatMap((summary) => summary.openHandles ?? [])
  return {
    reason,
    files: summaries.flatMap((summary) => summary.files),
    unhandled: summaries.flatMap((summary) => summary.unhandled),
    // The shards ran side by side: the run took as long as the slowest.
    durationMs: Math.max(...summaries.map((summary) => summary.durationMs)),
    ...(snapshots === undefined
      ? {}
      : { snapshots, snapshotsFail: summaries.some((summary) => summary.snapshotsFail === true) }),
    ...(openHandles.length === 0 ? {} : { openHandles }),
  }
}

/** Each shard's workers are its own: ids from two shards must not meet in one coverage store. */
const WORKER_ID_STRIDE = 1_000_000

async function replay<K extends BlobEventName>(
  bus: ReporterBus,
  name: K,
  args: readonly unknown[],
): Promise<void> {
  // The blob's format version says what each event carries.
  await bus.emit(name, ...(args as ReporterEvents[K]))
}

/**
 * Checks that `blobs` are the shards of one run (or the one blob of an unsharded run) written by
 * Provino `version`, and merges them. A set that is not whole, mixes versions, formats or runs, or
 * names a file twice is a `BlobError` saying why.
 * @public
 */
export function mergeBlobs(blobs: readonly LoadedBlob[], version: string): BlobMerge {
  const ordered = checked(blobs, version)
  const [first] = ordered
  if (first === undefined) throw new BlobError('BLOB_NONE', 'no blob reports to merge')
  const files = ordered.flatMap((blob) => blob.header.files)
  const { shard: _shard, workers: _workers, ...rest } = first.header.info
  const workers = ordered.reduce((sum, blob) => sum + (blob.header.info.workers ?? 0), 0)
  const info: RunInfo = {
    ...rest,
    ...(workers === 0 ? {} : { workers }),
    inBand: ordered.every((blob) => blob.header.info.inBand === true),
  }
  const takes = ordered.flatMap((blob, index) =>
    blob.takes.map(
      (raw): RawCoverage => ({ ...raw, workerId: raw.workerId + index * WORKER_ID_STRIDE }),
    ),
  )
  return {
    info,
    files,
    coverage: first.header.coverage,
    takes,
    summary: mergeSummaries(ordered),
    async play(bus) {
      await bus.emit('run:start', info, files)
      for (const blob of ordered) {
        for (const [name, args] of blob.events) await replay(bus, name, args)
      }
    },
  }
}
