// Where Babel's targets come from: browserslist's own lookup. Read from browserslist 4.29's
// `node.js`: the nearest `browserslist` file, `.browserslistrc` or `package.json` with a
// `browserslist` key, walking up from the directory Babel gives it (its `root`), these environment
// variables, and the files two of them name (`BROWSERSLIST_CONFIG` L242-244, `BROWSERSLIST_STATS`
// L201-203). A config that `extends` another package is read from `node_modules` by browserslist at
// run time, so it declines.
import { join, resolve } from 'node:path'
import { hashParts, stableJson } from '../../cache/fingerprint.ts'
import { type Declined, declined, isDeclined, type KeyContext } from './context.ts'
import { createUpwardDigest, type UpwardDigest } from './upward.ts'

export const BROWSERSLIST_ENV_NAMES: readonly string[] = [
  'BROWSERSLIST',
  'BROWSERSLIST_CONFIG',
  'BROWSERSLIST_ROOT_PATH',
  'BROWSERSLIST_ENV',
  'BROWSERSLIST_DANGEROUS_EXTEND',
  'BROWSERSLIST_STATS',
]

/** Whether a query list (a string, an array or an env map of either) has an `extends` query. */
function extendsAnother(value: unknown): boolean {
  if (typeof value === 'string') return /(^|[\s,])extends\s/.test(value)
  if (Array.isArray(value)) return value.some(extendsAnother)
  if (typeof value === 'object' && value !== null) return Object.values(value).some(extendsAnother)
  return false
}

/** Whether the text of a browserslist file has an `extends` query (one per line or comma). */
function queriesExtend(text: string): boolean {
  return extendsAnother(text.replace(/#[^\n]*/g, '').replaceAll('\n', ','))
}

/** What a `package.json` contributes to Babel and browserslist, and nothing else in it. */
export function manifestPart(ctx: KeyContext, directory: string): string | Declined {
  const path = join(directory, 'package.json')
  const text = ctx.readText(path)
  if (text === null) return '-'
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null) return declined(`${path} is not an object`)
    const list: unknown = Reflect.get(parsed, 'browserslist') ?? null
    if (extendsAnother(list))
      return declined(`${path} has a browserslist entry that extends another`)
    return hashParts([
      stableJson({
        babel: Reflect.get(parsed, 'babel') ?? null,
        browserslist: list,
        type: Reflect.get(parsed, 'type') ?? null,
      }),
    ])
  } catch {
    return declined(`${path} does not parse`)
  }
}

/** The browserslist inputs of the directory chain above `directory`. */
export function createBrowserslistDigest(ctx: KeyContext): UpwardDigest {
  return createUpwardDigest((directory) => {
    const parts: string[] = []
    for (const name of ['browserslist', '.browserslistrc']) {
      const text = ctx.readText(join(directory, name))
      if (text !== null && queriesExtend(text)) {
        return declined(`${join(directory, name)} extends another config`)
      }
      parts.push(text === null ? '-' : hashParts([text]))
    }
    const manifest = manifestPart(ctx, directory)
    if (isDeclined(manifest)) return manifest
    parts.push(manifest)
    return hashParts(parts)
  })
}

/**
 * The content of the files `BROWSERSLIST_CONFIG` and `BROWSERSLIST_STATS` name now (a path from the
 * working directory; `BROWSERSLIST_STATS` may also be JSON, which the variable's value already is).
 */
export function browserslistEnvFiles(ctx: KeyContext): string[] | Declined {
  const parts: string[] = []
  for (const name of ['BROWSERSLIST_CONFIG', 'BROWSERSLIST_STATS']) {
    const value = ctx.env[name]
    if (value === undefined || value === '') continue
    const text = ctx.readText(resolve(ctx.cwd, value))
    if (text !== null && queriesExtend(text)) {
      return declined(`${name} names a config that extends another`)
    }
    parts.push(`${name}:${text === null ? '-' : hashParts([text])}`)
  }
  return parts
}
