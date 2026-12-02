import { readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { RawCoverage, RunSummary } from '@provino/types'
import {
  BLOB_FORMAT,
  BlobError,
  type BlobEventName,
  type BlobHeader,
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

/**
 * Reads one blob file. A file that is not a blob, is cut off (no last line: the run that wrote it
 * did not finish) or has another format is a `BlobError`; the Provino version is the caller's check.
 * @public
 */
export async function readBlob(path: string): Promise<LoadedBlob> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (cause) {
    throw new BlobError('BLOB_UNREADABLE', `can't read ${path}: ${(cause as Error).message}`)
  }
  let header: BlobHeader | undefined
  let summary: RunSummary | undefined
  const events: [BlobEventName, readonly unknown[]][] = []
  const takes: RawCoverage[] = []
  for (const [index, line] of text.split('\n').entries()) {
    if (line === '') continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      // A cut-off last line is a run that did not finish; anywhere else it is not a blob.
      throw new BlobError(
        index === 0 ? 'BLOB_UNREADABLE' : 'BLOB_INCOMPLETE',
        index === 0
          ? `${path} is not a Provino blob report`
          : `${path} is incomplete (line ${index + 1} is cut off): the run that wrote it did not finish`,
      )
    }
    if (!Array.isArray(parsed)) {
      throw new BlobError('BLOB_UNREADABLE', `${path} is not a Provino blob report`)
    }
    const [tag, first, second]: unknown[] = parsed
    if (index === 0) {
      if (tag !== 'h' || !isRecord(first) || typeof first.format !== 'number') {
        throw new BlobError('BLOB_UNREADABLE', `${path} is not a Provino blob report`)
      }
      if (first.format !== BLOB_FORMAT) {
        throw new BlobError(
          'BLOB_FORMAT',
          `${path} is blob format ${first.format}; this Provino reads format ${BLOB_FORMAT}`,
        )
      }
      header = first as unknown as BlobHeader
    } else if (tag === 'e') {
      events.push([first as BlobEventName, second as readonly unknown[]])
    } else if (tag === 't') {
      takes.push(first as RawCoverage)
    } else if (tag === 'x') {
      summary = first as RunSummary
    }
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
 * Reads every blob file in `directory` (`blob.jsonl`, `blob-<i>-of-<n>.jsonl`), in name order.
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
  return Promise.all(files.map((name) => readBlob(join(dir, name))))
}
