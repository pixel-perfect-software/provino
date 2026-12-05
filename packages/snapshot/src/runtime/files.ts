// The worker's file I/O for snapshots: read a `.snap` file.
import { existsSync, readFileSync } from 'node:fs'
import {
  checkSnapHeader,
  evaluateSnapFile,
  type SnapshotData,
  SnapshotError,
  type SnapshotUpdateMode,
} from '@provino/snapshot'

/**
 * A `.snap` file as the state starts from it.
 * @internal
 */
export interface SnapFileRead {
  readonly data: SnapshotData
  /** Whether the file exists. */
  readonly exists: boolean
  /** The file has the wrong header and the run may rewrite it: it must be saved. */
  readonly dirty: boolean
}

/**
 * Reads a snapshot file. A missing file is empty data. A file whose header is one of
 * `legacyHeaders` is read as if it were `header`: it is rewritten for that alone only under `all`
 * (`-u`), and any save writes `header`. A file with any other header is rewritten when the mode allows writes, and is
 * an error under `none`, which writes nothing.
 * @internal
 */
export function readSnapFile(
  path: string,
  update: SnapshotUpdateMode,
  header: string,
  legacyHeaders: readonly string[],
): SnapFileRead {
  const exists = existsSync(path)
  const text = exists ? readFileSync(path, 'utf8') : ''
  const data = evaluateSnapFile(text)
  const legacy = text !== '' && legacyHeaders.some((other) => checkSnapHeader(text, other) === null)
  const problem = text === '' || legacy ? null : checkSnapHeader(text, header)
  if (problem !== null && update === 'none') {
    throw new SnapshotError('SNAPSHOT_HEADER_MISMATCH', problem)
  }
  return { data, exists, dirty: problem !== null || (legacy && update === 'all') }
}
