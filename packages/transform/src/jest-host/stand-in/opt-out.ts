// Whether a project keeps ts-jest: the `provino.tsJest` key of the nearest package.json at or
// above a project's rootDir. Pure over a read function. `provino`'s `jest-command.ts` validates the
// key with this code before a run, and the transformer host's plan reads it with the same code.
import { join } from 'node:path'
import { ancestors } from '../key/context.ts'

/**
 * What a project asks of a ts-jest rule: `native` (the default) runs its TypeScript through
 * Provino's own pipeline, `run` keeps ts-jest.
 * @public
 */
export type TsJestMode = 'native' | 'run'

/**
 * The key's value as read: the mode, or the message that says why the key is invalid.
 * @public
 */
export type TsJestModeResult =
  | { readonly ok: true; readonly mode: TsJestMode }
  | { readonly ok: false; readonly message: string }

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
  for (const dir of ancestors(rootDir)) {
    const path = join(dir, 'package.json')
    const text = read(path)
    if (text !== null) return fromManifest(path, text)
  }
  return { ok: true, mode: 'native' }
}

function fromManifest(path: string, text: string): TsJestModeResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: true, mode: 'native' }
  }
  if (typeof parsed !== 'object' || parsed === null || !('provino' in parsed)) {
    return { ok: true, mode: 'native' }
  }
  const section: unknown = parsed.provino
  if (typeof section !== 'object' || section === null || Array.isArray(section)) {
    return { ok: false, message: `${path}: "provino" must be an object like ${KEY}` }
  }
  if (!('tsJest' in section)) return { ok: true, mode: 'native' }
  const value: unknown = section.tsJest
  if (value === 'native' || value === 'run') return { ok: true, mode: value }
  return {
    ok: false,
    message: `${path}: ${KEY} cannot be ${JSON.stringify(value) ?? 'undefined'}`,
  }
}
