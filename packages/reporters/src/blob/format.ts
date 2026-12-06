// The blob report format (T9.8): what one run writes with the `blob` reporter and what
// `--merge-reports` reads. One file per run, one JSON array per line, the first element naming
// what the line is, so a reader can tell a file that was cut off (no `end` line) from a whole one.
import type { FileInfo, RawCoverage, ReporterEvents, RunInfo, RunSummary } from '@provino/types'

/**
 * The version of the blob format. A reader refuses any other: a change to a line, to the events
 * kept or to how a set is checked is a new number.
 */
export const BLOB_FORMAT = 2

/**
 * The events a blob keeps, in no particular order: all but the ones a merge makes itself
 * (`run:start`, `coverage`, `run:end`) and the watch ones. The reporter keeps these, and the
 * reader takes no other name.
 */
export const BLOB_EVENTS = [
  'file:queued',
  'file:start',
  'file:collected',
  'tasks:added',
  'task:start',
  'test:attempt-start',
  'test:attempt-end',
  'task:end',
  'hook:start',
  'hook:end',
  'annotation',
  'console',
  'unhandled',
  'file:end',
  'error',
] as const

/** Holds every name of `BLOB_EVENTS` to a bus event. */
type BusEvent<T extends keyof ReporterEvents> = T

/** The name of an event a blob keeps. */
export type BlobEventName = BusEvent<(typeof BLOB_EVENTS)[number]>

/** Whether `name` is the name of an event a blob keeps. */
export function isBlobEventName(name: unknown): name is BlobEventName {
  return (BLOB_EVENTS as readonly unknown[]).includes(name)
}

/**
 * What ties the shards of one run together: a merge refuses blobs that disagree on any of it. The
 * whole run's file list is `RunInfo.shard.listHash`.
 * @public
 */
export interface BlobRun {
  /** The commit the run's root was checked out at (`git rev-parse HEAD`), in a git checkout. */
  readonly commit?: string
  /** The id the run was given (`PROVINO_BLOB_RUN_ID`), the same for every shard of it. */
  readonly id?: string
}

/**
 * The first line: who wrote the file, which run it was a part of, and the run's start (what
 * `run:start` carried).
 * @public
 */
export interface BlobHeader {
  readonly format: typeof BLOB_FORMAT
  /** The Provino version that wrote it: a set from two versions is refused. */
  readonly provino: string
  /** Whether the run collected coverage, so its takes are in the file (possibly none). */
  readonly coverage: boolean
  readonly run: BlobRun
  readonly info: RunInfo
  readonly files: readonly FileInfo[]
}

/** One line of a blob, as the reporter writes it. */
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
