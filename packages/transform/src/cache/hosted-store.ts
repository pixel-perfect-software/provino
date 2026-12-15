// What the transform service made for a file, kept in the transform cache's directory so a worker
// reads it as it reads any entry: the channel to the service carries only small control messages.
// An entry is `<dir>/h/<2 hex>/<key>`: a one-line JSON header (the version, the lengths of the
// code and the map, the transformer's flags and key, the specifiers the output imports), a newline,
// the code, then the map's JSON text. The key names the setup, the file, the transformer's key (or
// the content, when it has none), the instrument flag and the mode, so a stale entry never matches.
// A write is a temporary file and a rename and a torn entry is a miss, as in `store.ts`. The `h`
// shard is not a hex pair, so no pipeline entry shares it, and `pruneCache` and a lockfile wipe
// reach it with the rest.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SourceMapV3, TransformServiceMode } from '@provino/types'
import { hashParts } from './fingerprint.ts'
import { WRITTEN_NAME, writeAtomic, writeCacheTag } from './store.ts'

/** The shard directory under the cache directory that holds the entries. */
export const HOSTED_SHARD = 'h'

const VERSION = 1

/** What the service keeps for one transformed file. */
export interface HostedEntry {
  readonly code: string
  readonly map: SourceMapV3 | null
  readonly canInstrument: boolean
  readonly transformerCacheKey: string | null
  /** The specifiers the output imports or requires, for the prefetch walk. */
  readonly deps: readonly string[]
}

/** What an entry's key is made from. */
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

export function hostedKey(parts: HostedKeyParts): string {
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

export interface HostedStore {
  get(key: string): HostedEntry | undefined
  /** Whether the entry was written: a shard directory that was removed is made again once. */
  set(key: string, entry: HostedEntry): boolean
}

interface Header {
  readonly v: number
  readonly codeBytes: number
  readonly mapBytes: number
  readonly canInstrument: boolean
  readonly transformerCacheKey: string | null
  readonly deps: readonly string[]
}

function isHeader(value: unknown): value is Header {
  if (typeof value !== 'object' || value === null) return false
  const header = value as Record<string, unknown>
  return (
    header.v === VERSION &&
    typeof header.codeBytes === 'number' &&
    typeof header.mapBytes === 'number' &&
    typeof header.canInstrument === 'boolean' &&
    (header.transformerCacheKey === null || typeof header.transformerCacheKey === 'string') &&
    Array.isArray(header.deps) &&
    header.deps.every((dep) => typeof dep === 'string')
  )
}

/** Opens the hosted entries under `dir` (the transform cache's directory). Nothing is made until a `set`. */
export function createHostedStore(dir: string): HostedStore {
  const root = join(dir, HOSTED_SHARD)
  const made = new Set<string>()
  let marked = false
  return {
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
          deps: header.deps,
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
        deps: entry.deps,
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
