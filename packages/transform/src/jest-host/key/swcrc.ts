// `.swcrc` lookup and what it may hold. @swc/jest 0.2.39 reads `.swcrc` at the working directory when
// its options are empty (JSONC, `index.js` L115-132), and swc itself looks for one from the file's
// directory when given a filename (`@swc/types` L285-286). The chain from the file's directory to the
// file system's root is hashed either way, so a wrong guess about swc's own default only costs
// misses. A config that names a wasm plugin, or `jsc.paths` (module resolution that reads files),
// is an input a key can't list: it declines.
import { dirname, join } from 'node:path'
import { hashParts } from '../../cache/fingerprint.ts'
import { type Declined, declined, isDeclined, type KeyContext } from './context.ts'
import { parseLenientJson } from './jsonc.ts'
import { asRecord } from './recipe.ts'

/** What a set of swc options asks of a key. */
export interface SwcOptionFacts {
  /** Environment variables swc reads at compile time (`jsc.transform.optimizer.globals.envs`). */
  readonly envNames: readonly string[]
  /** `experimental.customCoverageInstrumentation.enabled`: swc instruments when asked to. */
  readonly customCoverage: boolean
}

/** The facts of one options object (or an array of them), or a decline. */
export function inspectSwcOptions(value: unknown, where: string): SwcOptionFacts | Declined {
  const envNames = new Set<string>()
  let customCoverage = false
  for (const options of Array.isArray(value) ? value : [value]) {
    const record = asRecord(options)
    if (record === null) continue
    const jsc = asRecord(record.jsc)
    if (asRecord(jsc?.experimental)?.plugins !== undefined) {
      return declined(`${where} sets jsc.experimental.plugins`)
    }
    if (jsc?.paths !== undefined) return declined(`${where} sets jsc.paths`)
    const envs = asRecord(asRecord(asRecord(jsc?.transform)?.optimizer)?.globals)?.envs
    if (Array.isArray(envs)) {
      for (const name of envs) if (typeof name === 'string') envNames.add(name)
    } else {
      for (const name of Object.keys(asRecord(envs) ?? {})) envNames.add(name)
    }
    const coverage = asRecord(asRecord(record.experimental)?.customCoverageInstrumentation)
    if (coverage?.enabled) customCoverage = true
  }
  return { envNames: [...envNames].sort(), customCoverage }
}

/** The facts of a `.swcrc`-style file's text (`null` text is no file), or a decline. */
export function inspectSwcFile(
  path: string,
  text: string | null,
): SwcOptionFacts | Declined | null {
  if (text === null) return null
  const parsed = parseLenientJson(text)
  if (parsed === undefined) return declined(`${path} cannot be parsed`)
  return inspectSwcOptions(parsed, path)
}

/** What the `.swcrc` files from a directory up contribute to a file's key. */
export interface SwcrcChain {
  readonly digest: string
  readonly envNames: readonly string[]
}

export function createSwcrcChain(ctx: KeyContext): (directory: string) => SwcrcChain | Declined {
  const memo = new Map<string, SwcrcChain | Declined>()
  function chain(directory: string): SwcrcChain | Declined {
    const known = memo.get(directory)
    if (known !== undefined) return known
    const path = join(directory, '.swcrc')
    const text = ctx.readText(path)
    const facts = inspectSwcFile(path, text)
    let result: SwcrcChain | Declined
    if (facts !== null && isDeclined(facts)) result = facts
    else {
      const parent = dirname(directory)
      const above = parent === directory ? null : chain(parent)
      if (above !== null && isDeclined(above)) result = above
      else {
        result = {
          digest: hashParts([text === null ? '-' : hashParts([text]), above?.digest ?? '']),
          envNames: [...new Set([...(facts?.envNames ?? []), ...(above?.envNames ?? [])])].sort(),
        }
      }
    }
    memo.set(directory, result)
    return result
  }
  return chain
}
