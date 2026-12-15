// The project's choice to keep ts-jest: the `provino.tsJest` key of the nearest package.json at or
// above a project's rootDir. Pure over a read function, so the Jest config reader validates the key
// with the same code the transformer host reads it with.
import { dirname, join } from 'node:path'

/**
 * What a project asks of a ts-jest rule: `native` (the default) runs its TypeScript through
 * Provino's own pipeline, `run` keeps ts-jest.
 * @public
 */
export type TsJestMode = 'native' | 'run'

/**
 * The key's value as read: the mode and the package.json it came from (`null` when no
 * package.json was found), or the reason the key is invalid.
 * @public
 */
export type TsJestModeResult =
  | { readonly ok: true; readonly mode: TsJestMode; readonly source: string | null }
  | { readonly ok: false; readonly path: string; readonly message: string }

/** The key as a user writes it, for messages. */
const KEY = '"provino": { "tsJest": "native" | "run" }'

/**
 * Reads `"provino": { "tsJest": "run" }` from the nearest package.json at or above `rootDir`
 * (that file decides, even when it has no key). `read` returns a file's text or `null` when it is
 * absent. A package.json that isn't JSON counts as having no key: whoever needs the file reports it.
 * @public
 */
export function readTsJestMode(
  rootDir: string,
  read: (path: string) => string | null,
): TsJestModeResult {
  for (let dir = rootDir; ; dir = dirname(dir)) {
    const path = join(dir, 'package.json')
    const text = read(path)
    if (text !== null) return fromManifest(path, text)
    if (dirname(dir) === dir) return { ok: true, mode: 'native', source: null }
  }
}

function fromManifest(path: string, text: string): TsJestModeResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: true, mode: 'native', source: path }
  }
  if (typeof parsed !== 'object' || parsed === null || !('provino' in parsed)) {
    return { ok: true, mode: 'native', source: path }
  }
  const section: unknown = parsed.provino
  if (typeof section !== 'object' || section === null || Array.isArray(section)) {
    return { ok: false, path, message: `${path}: "provino" must be an object like ${KEY}` }
  }
  if (!('tsJest' in section)) return { ok: true, mode: 'native', source: path }
  const value: unknown = section.tsJest
  if (value === 'native' || value === 'run') return { ok: true, mode: value, source: path }
  return {
    ok: false,
    path,
    message: `${path}: ${KEY} cannot be ${JSON.stringify(value) ?? 'undefined'}`,
  }
}
