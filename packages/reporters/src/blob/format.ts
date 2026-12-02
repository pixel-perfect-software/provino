// The blob report format (T9.8): what one run writes with the `blob` reporter and what
// `--merge-reports` reads. One file per run, one JSON array per line, the first element naming
// what the line is, so a reader can tell a file that was cut off (no `end` line) from a whole one.
import type { FileInfo, RawCoverage, ReporterEvents, RunInfo, RunSummary } from '@provino/types'

/**
 * The version of the blob format. A reader refuses any other: a change to a line, to the events
 * kept or to how a set is checked is a new number.
 * @public
 */
export const BLOB_FORMAT = 1

/**
 * The first line: who wrote the file, and the run's start (what `run:start` carried).
 * @public
 */
export interface BlobHeader {
  readonly format: typeof BLOB_FORMAT
  /** The Provino version that wrote it: a set from two versions is refused. */
  readonly provino: string
  /** Whether the run collected coverage, so its takes are in the file (possibly none). */
  readonly coverage: boolean
  readonly info: RunInfo
  readonly files: readonly FileInfo[]
}

/** The events a blob keeps: all but the ones a merge makes itself (`run:start`, `coverage`, `run:end`) and the watch ones. */
export type BlobEventName = Exclude<
  keyof ReporterEvents,
  'run:start' | 'run:end' | 'coverage' | 'watch:waiting' | 'watch:rerun'
>

/**
 * One line of a blob, as the reporter writes it.
 * @public
 */
export type BlobLine =
  | readonly ['h', BlobHeader]
  | readonly ['e', BlobEventName, readonly unknown[]]
  | readonly ['t', RawCoverage]
  /** The last line: the run's summary without its coverage (a merge computes that from the takes). */
  | readonly ['x', RunSummary]

/**
 * Thrown when blobs can't be read or don't belong together; the message says why and is meant for
 * the person who ran the command.
 * @public
 */
export class BlobError extends Error {
  override readonly name = 'BlobError'
  readonly code: BlobErrorCode

  constructor(code: BlobErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

/**
 * Why blobs were refused: none found, a file that is not whole or not a blob, another format or
 * Provino version, or a set that is not the shards of one run.
 * @public
 */
export type BlobErrorCode =
  | 'BLOB_NONE'
  | 'BLOB_UNREADABLE'
  | 'BLOB_INCOMPLETE'
  | 'BLOB_FORMAT'
  | 'BLOB_VERSION'
  | 'BLOB_SET'
  | 'BLOB_WATCH'

/** The name of a run's blob file in the blob directory. */
export function blobFileName(shard: RunInfo['shard']): string {
  return shard === undefined ? 'blob.jsonl' : `blob-${shard.index}-of-${shard.count}.jsonl`
}

/** Whether `name` is the name of a blob file (what a merge reads from a directory). */
export function isBlobFileName(name: string): boolean {
  return /^blob(-\d+-of-\d+)?\.jsonl$/.test(name)
}
