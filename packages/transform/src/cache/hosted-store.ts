// What the transform service made for a file, kept in the transform cache's directory so a worker
// reads it as it reads any entry: the channel to the service carries only small control messages.
// An entry is `<dir>/h/<2 hex>/<key>`: a one-line JSON header (the version, the lengths of the
// code and the map, the transformer's flags and key, the specifiers the output imports), a newline,
// the code, then the map's JSON text. The key names the setup, the file, the transformer's key (or
// the content, when it has none), the instrument flag and the mode, so a stale entry never matches.
// A write is a temporary file and a rename and a torn entry is a miss, as in `store.ts`. The `h`
// shard is not a hex pair, so no pipeline entry shares it, and `pruneCache` and a lockfile wipe
// reach it with the rest.
import {
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type { SourceMapV3, TransformServiceMode } from '@provino/types'
import { hashParts } from './fingerprint.ts'
import { WRITTEN_NAME, writeAtomic, writeCacheTag } from './store.ts'

/** The shard directory under the cache directory that holds the entries. */
export const HOSTED_SHARD = 'h'

const VERSION = 2

/** More than a header ever is: the header holds a few flags and a key, no source text. */
const HEADER_PROBE_BYTES = 1024

/**
 * What the service keeps for one transformed file.
 * @internal
 */
export interface HostedEntry {
  readonly code: string
  readonly map: SourceMapV3 | null
  readonly canInstrument: boolean
  readonly transformerCacheKey: string | null
}

/**
 * What an entry's key is made from.
 * @internal
 */
export interface HostedKeyParts {
  /** The transform setup's `fingerprint`. */
  readonly fingerprint: string
  readonly filename: string
  /** The key the host gave the file; `null` when the content is the key. */
  readonly transformerKey: string | null
  readonly source: string
  readonly instrument: boolean
  readonly mode: TransformServiceMode
}

/**
 * The key of an entry made from its parts.
 * @internal
 */
export function hostedEntryKey(parts: HostedKeyParts): string {
  return hashParts([
    'hosted',
    parts.fingerprint,
    parts.filename,
    parts.instrument ? 'instrument' : 'plain',
    parts.mode,
    parts.transformerKey === null ? 'content' : 'transformer',
    parts.transformerKey ?? parts.source,
  ])
}

/**
 * What a worker's `transform` request names: the one place the service and the worker both make
 * an entry's key from.
 * @internal
 */
export interface HostedKeyRequest {
  readonly filename: string
  readonly source: string
  readonly instrument: boolean
  /** The key the host gave the file; `null` when the content is the key. */
  readonly key: string | null
  readonly mode: TransformServiceMode
}

/**
 * The key of the entry for `request` under the setup `fingerprint`.
 * @internal
 */
export function hostedKeyFor(fingerprint: string, request: HostedKeyRequest): string {
  return hostedEntryKey({
    fingerprint,
    filename: request.filename,
    transformerKey: request.key,
    source: request.source,
    instrument: request.instrument,
    mode: request.mode,
  })
}

/** @internal */
export interface HostedStore {
  get(key: string): HostedEntry | undefined
  /** Whether a whole entry is there, read from its header and size alone. */
  has(key: string): boolean
  /** Whether the entry was written: a shard directory that was removed is made again once. */
  set(key: string, entry: HostedEntry): boolean
}

interface Header {
  readonly v: number
  readonly codeBytes: number
  readonly mapBytes: number
  readonly canInstrument: boolean
  readonly transformerCacheKey: string | null
}

function isHeader(value: unknown): value is Header {
  if (typeof value !== 'object' || value === null) return false
  const header = value as Record<string, unknown>
  return (
    header.v === VERSION &&
    typeof header.codeBytes === 'number' &&
    typeof header.mapBytes === 'number' &&
    typeof header.canInstrument === 'boolean' &&
    (header.transformerCacheKey === null || typeof header.transformerCacheKey === 'string')
  )
}

/**
 * Opens the hosted entries under `dir` (the transform cache's directory). Nothing is made until a `set`.
 * @internal
 */
export function createHostedStore(dir: string): HostedStore {
  const root = join(dir, HOSTED_SHARD)
  const made = new Set<string>()
  let marked = false
  return {
    has(key) {
      let fd: number
      try {
        fd = openSync(join(root, key.slice(0, 2), key), 'r')
      } catch {
        return false
      }
      try {
        const head = Buffer.allocUnsafe(HEADER_PROBE_BYTES)
        const read = readSync(fd, head, 0, head.length, 0)
        const newline = head.subarray(0, read).indexOf(0x0a)
        if (newline < 0) return false
        const header: unknown = JSON.parse(head.toString('utf8', 0, newline))
        if (!isHeader(header)) return false
        return fstatSync(fd).size === newline + 1 + header.codeBytes + header.mapBytes
      } catch {
        return false
      } finally {
        closeSync(fd)
      }
    },
    get(key) {
      let data: Buffer
      try {
        data = readFileSync(join(root, key.slice(0, 2), key))
      } catch {
        return undefined
      }
      try {
        const newline = data.indexOf(0x0a)
        if (newline < 0) return undefined
        const header: unknown = JSON.parse(data.toString('utf8', 0, newline))
        if (!isHeader(header)) return undefined
        const mapStart = newline + 1 + header.codeBytes
        if (data.length !== mapStart + header.mapBytes) return undefined
        return {
          code: data.toString('utf8', newline + 1, mapStart),
          map:
            header.mapBytes === 0
              ? null
              : (JSON.parse(data.toString('utf8', mapStart)) as SourceMapV3),
          canInstrument: header.canInstrument,
          transformerCacheKey: header.transformerCacheKey,
        }
      } catch {
        return undefined
      }
    },
    set(key, entry) {
      const shard = join(root, key.slice(0, 2))
      const code = Buffer.from(entry.code, 'utf8')
      const map = entry.map === null ? Buffer.alloc(0) : Buffer.from(JSON.stringify(entry.map))
      const header: Header = {
        v: VERSION,
        codeBytes: code.length,
        mapBytes: map.length,
        canInstrument: entry.canInstrument,
        transformerCacheKey: entry.transformerCacheKey,
      }
      const bytes = Buffer.concat([Buffer.from(`${JSON.stringify(header)}\n`), code, map])
      // A shard directory removed since it was made (a cache wipe, a test) is made again, once.
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          if (!made.has(shard) || attempt > 0) {
            mkdirSync(shard, { recursive: true })
            made.add(shard)
            writeCacheTag(dir)
          }
          writeAtomic(join(shard, key), bytes)
          if (!marked) {
            writeFileSync(join(dir, WRITTEN_NAME), '')
            marked = true
          }
          return true
        } catch {
          made.delete(shard)
        }
      }
      return false
    },
  }
}
