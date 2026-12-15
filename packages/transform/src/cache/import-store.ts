// The specifiers a file imports, keyed by the hash of its content: what the import graph reads
// instead of parsing a file again. An entry is `<dir>/<2 hex>/<hash>.imports`, one JSON value
// (`v`, the scanner's version, the specifiers). They sit at the depth `pruneCache` walks (so they
// age out with the rest) and `store.get` never opens one (its keys have no suffix). A torn entry, a
// bad value or another version is a miss. Everything is best effort.
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { writeAtomic } from './store.ts'

const VERSION = 2

/**
 * A directory of import lists by content hash.
 * @internal
 */
export interface ImportStore {
  get(contentHash: string): readonly string[] | null
  set(contentHash: string, specifiers: readonly string[]): void
}

/**
 * `scanner` names the version of the scan that made the lists: an entry another scanner wrote is a
 * miss, so a change to what a scan reads never serves an older scan's answer.
 */
export function createImportStore(dir: string, scanner: string): ImportStore {
  const pathOf = (hash: string): string => join(dir, hash.slice(0, 2), `${hash}.imports`)
  return {
    get(contentHash) {
      try {
        const entry: unknown = JSON.parse(readFileSync(pathOf(contentHash), 'utf8'))
        if (
          typeof entry !== 'object' ||
          entry === null ||
          Reflect.get(entry, 'v') !== VERSION ||
          Reflect.get(entry, 'scanner') !== scanner
        ) {
          return null
        }
        const imports: unknown = Reflect.get(entry, 'imports')
        if (!Array.isArray(imports) || !imports.every((item) => typeof item === 'string')) {
          return null
        }
        return imports
      } catch {
        return null
      }
    },
    set(contentHash, specifiers) {
      const path = pathOf(contentHash)
      try {
        mkdirSync(dirname(path), { recursive: true })
        writeAtomic(path, JSON.stringify({ v: VERSION, scanner, imports: specifiers }))
      } catch {
        // Best effort: an entry that can't be written is one that misses.
      }
    },
  }
}
