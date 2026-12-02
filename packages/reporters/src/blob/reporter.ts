import { type FileHandle, mkdir, open, rename, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { RawCoverage, Reporter, ReporterHandlers, RunInfo } from '@provino/types'
import { DEFAULT_BLOB_DIR } from '../blob-dir.ts'
import { temporaryPath } from '../internal/write-file.ts'
import {
  BLOB_EVENTS,
  BLOB_FORMAT,
  BlobError,
  type BlobHeader,
  type BlobLine,
  type BlobRun,
  blobFileName,
} from './format.ts'

/**
 * Options for `blobReporter`.
 * @public
 */
export interface BlobReporterOptions {
  /**
   * The directory the run's blob goes in (created; default `blob-report`). A run writes one file:
   * `blob.jsonl`, or `blob-<i>-of-<n>.jsonl` for a shard.
   */
  readonly outputDir?: string
  /** The Provino version, recorded so a merge refuses a set from two versions. */
  readonly version: string
  /** Whether the run collects coverage: its raw takes (`takeCoverage`) are kept in the file. */
  readonly coverage?: boolean
  /** What ties this run's shards together (its commit, its id), recorded so a merge can check it. */
  readonly run?: BlobRun
}

/**
 * The `blob` reporter: a reporter that also takes a run's raw coverage.
 * @public
 */
export interface BlobReporter extends Reporter {
  /** Keeps one raw coverage take (`RunCoverageHooks.onTake`) in the file. */
  takeCoverage(raw: RawCoverage): void
  /** Closes the file and removes it unless `run:end` finished it: for a run that ended without one. */
  abandon(): Promise<void>
}

/** Written to the file in pieces about this big, so a long run holds a bounded buffer. */
const FLUSH_BYTES = 256 * 1024

/**
 * The `blob` reporter (T9.8): writes one run's whole result, every event the other reporters
 * hear and the raw coverage takes, to a file in `outputDir`, so `--merge-reports` can play the
 * runs of several machines (the shards of one run) through the reporters later.
 *
 * - The file is written as the run goes (events are buffered 256 KiB at a time) to a temporary
 *   name and renamed when `run:end` has been written, so a run that dies leaves no blob that
 *   looks whole.
 * - A watch run has no blob: it throws at `run:start`, and the bus records it as a failure.
 * - The summary's coverage is left out: a merge finishes it from the takes, since a shard's own
 *   map, and its thresholds, are for a part of the run.
 * @public
 */
export function blobReporter(options: BlobReporterOptions): BlobReporter {
  const directory = resolve(options.outputDir ?? DEFAULT_BLOB_DIR)
  let temp: string | undefined
  let target: string | undefined
  let handle: FileHandle | undefined
  let buffer = ''
  /** Writes in order; each failure is kept and thrown at `run:end`. */
  let chain: Promise<void> = Promise.resolve()
  let failure: unknown
  /** Set once the file is renamed to its name: nothing is left to remove. */
  let finished = false

  const flush = (): Promise<void> => {
    const chunk = buffer
    buffer = ''
    const file = handle
    if (file === undefined || chunk === '') return chain
    chain = chain.then(async () => {
      if (failure !== undefined) return
      try {
        await file.write(chunk)
      } catch (error) {
        failure = error
      }
    })
    return chain
  }

  /** Adds a line; the caller awaits the result so a slow disk slows the run, not memory. */
  function append(line: BlobLine): Promise<void> | undefined {
    if (handle === undefined) return undefined
    buffer += `${JSON.stringify(line)}\n`
    return buffer.length >= FLUSH_BYTES ? flush() : undefined
  }

  async function discard(): Promise<void> {
    if (finished) return
    const file = handle
    handle = undefined
    buffer = ''
    await chain.catch(() => undefined)
    await file?.close().catch(() => undefined)
    if (temp !== undefined) await rm(temp, { force: true })
  }

  // One handler per kept event, each writing its arguments as they came. What a reporter threw is
  // each run's own business, not part of its result. `fromEntries` loses the per-name types the
  // handlers have: each takes its event's arguments as `unknown[]` and writes them as they are.
  const kept = Object.fromEntries(
    BLOB_EVENTS.map((name) => [
      name,
      (...args: unknown[]) =>
        name === 'error' && args[1] === 'reporter' ? undefined : append(['e', name, args]),
    ]),
  ) as ReporterHandlers

  return {
    ...kept,
    name: 'blob',

    takeCoverage(raw) {
      void append(['t', raw])
    },

    abandon: discard,

    async 'run:start'(info: RunInfo, files) {
      if (info.watch) {
        throw new BlobError(
          'BLOB_WATCH',
          'the blob reporter keeps one run: it does not take --watch',
        )
      }
      target = join(directory, blobFileName(info.shard))
      temp = temporaryPath(target)
      await mkdir(directory, { recursive: true })
      handle = await open(temp, 'wx')
      const header: BlobHeader = {
        format: BLOB_FORMAT,
        provino: options.version,
        coverage: options.coverage === true,
        run: options.run ?? {},
        info,
        files,
      }
      await append(['h', header])
    },

    async 'run:end'(summary) {
      if (handle === undefined || target === undefined || temp === undefined) return
      // The coverage is the merge's to make from the takes.
      const { coverage: _coverage, ...rest } = summary
      void append(['x', rest])
      const file = handle
      try {
        await flush()
        if (failure !== undefined) throw failure
        handle = undefined
        await file.close()
        await rename(temp, target)
        finished = true
      } catch (error) {
        await discard()
        throw error
      }
    },
  }
}
