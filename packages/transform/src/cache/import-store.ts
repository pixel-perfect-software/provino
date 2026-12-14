// The specifiers a file imports, keyed by the hash of its content: what the import graph reads
// instead of parsing a file again. An entry is `<dir>/<2 hex>/<hash>.imports`, a one-line JSON header
// (`v` 1, the scanner's version, the body's length in bytes), `\n` and the specifiers as a JSON array. They sit at the depth
// `pruneCache` walks (so they age out with the rest) and `store.get` never opens one (its keys have
// no suffix). A torn entry, a bad header or another version is a miss. Everything is best effort.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const VERSION = 1

/**
 * A directory of import lists by content hash.
 * @internal
 */
export interface ImportStore {
  get(contentHash: string): readonly string[] | null
  set(contentHash: string, specifiers: readonly string[]): void
}

let counter = 0

/**
 * `scanner` names the version of the scan that made the lists: an entry another scanner wrote is a
 * miss, so a change to what a scan reads never serves an older scan's answer.
 */
export function createImportStore(dir: string, scanner: string): ImportStore {
  const pathOf = (hash: string): string => join(dir, hash.slice(0, 2), `${hash}.imports`)
  return {
    get(contentHash) {
      let text: string
      try {
        text = readFileSync(pathOf(contentHash), 'utf8')
      } catch {
        return null
      }
      const newline = text.indexOf('\n')
      if (newline === -1) return null
      try {
        const header: unknown = JSON.parse(text.slice(0, newline))
        const body = text.slice(newline + 1)
        if (
          typeof header !== 'object' ||
          header === null ||
          Reflect.get(header, 'v') !== VERSION ||
          Reflect.get(header, 'scanner') !== scanner ||
          Reflect.get(header, 'bytes') !== Buffer.byteLength(body)
        ) {
          return null
        }
        const parsed: unknown = JSON.parse(body)
        if (!Array.isArray(parsed) || !parsed.every((entry) => typeof entry === 'string')) {
          return null
        }
        return parsed
      } catch {
        return null
      }
    },
    set(contentHash, specifiers) {
      const path = pathOf(contentHash)
      const body = JSON.stringify(specifiers)
      const temporary = `${path}.${process.pid}.${counter++}.tmp`
      try {
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(
          temporary,
          `${JSON.stringify({ v: VERSION, scanner, bytes: Buffer.byteLength(body) })}\n${body}`,
        )
        renameSync(temporary, path)
      } catch {
        rmSync(temporary, { force: true })
      }
    },
  }
}
