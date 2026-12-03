import { createReadStream } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import type { RawCoverage, RunSummary } from '@provino/types'
import {
  BLOB_FORMAT,
  BlobError,
  type BlobEventName,
  type BlobHeader,
  isBlobEventName,
  isBlobFileName,
} from './format.ts'

/**
 * One blob file, read.
 * @public
 */
export interface LoadedBlob {
  readonly file: string
  readonly header: BlobHeader
  /** The events in the order the run's bus heard them. */
  readonly events: readonly (readonly [BlobEventName, readonly unknown[]])[]
  readonly takes: readonly RawCoverage[]
  /** The run's summary, without its coverage. */
  readonly summary: RunSummary
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const isString = (value: unknown): value is string => typeof value === 'string'
const isOptionalString = (value: unknown): boolean => value === undefined || isString(value)

/** A `RunInfo` as `run:start` carries it: the fields a merge reads, of the right kinds. */
function isRunInfo(value: unknown): boolean {
  if (!isRecord(value)) return false
  const { shard } = value
  return (
    isString(value.root) &&
    Array.isArray(value.projects) &&
    value.projects.every(isString) &&
    typeof value.startTime === 'number' &&
    typeof value.watch === 'boolean' &&
    (value.workers === undefined || typeof value.workers === 'number') &&
    (value.inBand === undefined || typeof value.inBand === 'boolean') &&
    (shard === undefined ||
      (isRecord(shard) &&
        Number.isInteger(shard.index) &&
        Number.isInteger(shard.count) &&
        isOptionalString(shard.listHash)))
  )
}

/** Whether a parsed first line's record (format already checked) is a whole header. */
function isHeader(value: Readonly<Record<string, unknown>>): boolean {
  const { run, files } = value
  return (
    isString(value.provino) &&
    typeof value.coverage === 'boolean' &&
    isRecord(run) &&
    isOptionalString(run.commit) &&
    isOptionalString(run.id) &&
    isRunInfo(value.info) &&
    Array.isArray(files) &&
    files.every((file) => isRecord(file) && isString(file.path) && isString(file.project))
  )
}

function isTake(value: unknown): value is RawCoverage {
  return (
    isRecord(value) &&
    (value.kind === 'v8' || value.kind === 'istanbul') &&
    typeof value.workerId === 'number'
  )
}

function isSummary(value: unknown): value is RunSummary {
  return (
    isRecord(value) &&
    isString(value.reason) &&
    Array.isArray(value.files) &&
    Array.isArray(value.unhandled) &&
    typeof value.durationMs === 'number'
  )
}

/**
 * Reads one blob file, a line at a time. A file that is not a blob (a line of the wrong shape, an
 * event no blob keeps), is cut off (no last line: the run that wrote it did not finish) or has
 * another format is a `BlobError`; the Provino version is the caller's check.
 * @public
 */
export async function readBlob(path: string): Promise<LoadedBlob> {
  const notABlob = (why: string): BlobError =>
    new BlobError('BLOB_UNREADABLE', `${path} is not a Provino blob report (${why})`)
  let header: BlobHeader | undefined
  let summary: RunSummary | undefined
  const events: [BlobEventName, readonly unknown[]][] = []
  const takes: RawCoverage[] = []
  const stream = createReadStream(path, { encoding: 'utf8' })
  const lines = createInterface({ input: stream, crlfDelay: Number.POSITIVE_INFINITY })
  let index = -1
  try {
    for await (const line of lines) {
      index++
      if (line === '') continue
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        // A cut-off last line is a run that did not finish; a first line is not a blob's.
        if (index === 0) throw notABlob('its first line is not JSON')
        throw new BlobError(
          'BLOB_INCOMPLETE',
          `${path} is incomplete (line ${index + 1} is cut off): the run that wrote it did not finish`,
        )
      }
      if (!Array.isArray(parsed)) throw notABlob(`line ${index + 1} is not an array`)
      const [tag, first, second]: unknown[] = parsed
      if (index === 0) {
        if (tag !== 'h' || !isRecord(first) || typeof first.format !== 'number') {
          throw notABlob('it has no header')
        }
        if (first.format !== BLOB_FORMAT) {
          throw new BlobError(
            'BLOB_FORMAT',
            `${path} is blob format ${first.format}; this Provino reads format ${BLOB_FORMAT}`,
          )
        }
        if (!isHeader(first)) throw notABlob('its header is not whole')
        // Every field `BlobHeader` has was checked by `isHeader`.
        header = first as unknown as BlobHeader
      } else if (tag === 'e') {
        if (!isBlobEventName(first) || !Array.isArray(second)) {
          throw notABlob(`line ${index + 1} is not an event a blob keeps`)
        }
        events.push([first, second])
      } else if (tag === 't') {
        if (!isTake(first)) throw notABlob(`line ${index + 1} is not a coverage take`)
        takes.push(first)
      } else if (tag === 'x') {
        if (!isSummary(first)) throw notABlob(`line ${index + 1} is not a run's summary`)
        summary = first
      } else {
        throw notABlob(`line ${index + 1} is of no kind a blob has`)
      }
    }
  } catch (cause) {
    if (cause instanceof BlobError) throw cause
    throw new BlobError('BLOB_UNREADABLE', `can't read ${path}: ${(cause as Error).message}`)
  } finally {
    lines.close()
    stream.destroy()
  }
  if (header === undefined || summary === undefined) {
    throw new BlobError(
      'BLOB_INCOMPLETE',
      `${path} is incomplete (it has no last line): the run that wrote it did not finish`,
    )
  }
  return { file: path, header, events, takes, summary }
}

/**
 * Reads every blob file in `directory` (`blob.jsonl`, `blob-<i>-of-<n>.jsonl`), in name order, one
 * after another.
 * @public
 */
export async function readBlobDirectory(directory: string): Promise<readonly LoadedBlob[]> {
  const dir = resolve(directory)
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    throw new BlobError('BLOB_NONE', `no blob reports: ${dir} can't be read`)
  }
  const files = names.filter(isBlobFileName).toSorted()
  if (files.length === 0) {
    throw new BlobError(
      'BLOB_NONE',
      `no blob reports in ${dir} (expected blob.jsonl or blob-<i>-of-<n>.jsonl, written by --reporter blob)`,
    )
  }
  const blobs: LoadedBlob[] = []
  for (const name of files) blobs.push(await readBlob(join(dir, name)))
  return blobs
}
