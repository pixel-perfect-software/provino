// Where Babel's targets come from: browserslist's own lookup. Read from browserslist 4.x's
// `node.js`: the nearest `browserslist` file, `.browserslistrc` or `package.json` with a
// `browserslist` key, walking up from the file's directory, and these environment variables.
import { join } from 'node:path'
import { hashParts, stableJson } from '../../cache/fingerprint.ts'
import { declined, type KeyContext } from './context.ts'
import { createUpwardDigest, type UpwardDigest } from './upward.ts'

export const BROWSERSLIST_ENV_NAMES: readonly string[] = [
  'BROWSERSLIST',
  'BROWSERSLIST_CONFIG',
  'BROWSERSLIST_ROOT_PATH',
  'BROWSERSLIST_ENV',
  'BROWSERSLIST_DANGEROUS_EXTEND',
  'BROWSERSLIST_STATS',
]

/** What a `package.json` contributes to Babel and browserslist, and nothing else in it. */
export function manifestPart(
  ctx: KeyContext,
  directory: string,
): string | ReturnType<typeof declined> {
  const path = join(directory, 'package.json')
  const text = ctx.readText(path)
  if (text === null) return '-'
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null) return declined(`${path} is not an object`)
    return hashParts([
      stableJson({
        babel: Reflect.get(parsed, 'babel') ?? null,
        browserslist: Reflect.get(parsed, 'browserslist') ?? null,
        type: Reflect.get(parsed, 'type') ?? null,
      }),
    ])
  } catch {
    return declined(`${path} does not parse`)
  }
}

/** The browserslist inputs of the directory chain above a file. */
export function createBrowserslistDigest(ctx: KeyContext): UpwardDigest {
  return createUpwardDigest((directory) => {
    const parts: string[] = []
    for (const name of ['browserslist', '.browserslistrc']) {
      const text = ctx.readText(join(directory, name))
      if (text !== null && /^\s*extends\s/m.test(text)) {
        return declined(`${join(directory, name)} extends another config`)
      }
      parts.push(text === null ? '-' : hashParts([text]))
    }
    const manifest = manifestPart(ctx, directory)
    if (typeof manifest !== 'string') return manifest
    parts.push(manifest)
    return hashParts(parts)
  })
}
