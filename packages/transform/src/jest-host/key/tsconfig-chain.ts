// A tsconfig as TypeScript sees it for a key: the `extends` chain (every file's text is an input),
// the merged `compilerOptions`, and where `paths` and `baseUrl` are relative to. Read from ts-jest
// 29.4's `legacy/config/config-set.js`: `tsconfig` option L509-533 (`<rootDir>` expanded L588-602),
// `ts.findConfigFile(rootDir)` upward, then `parseJsonConfigFileContent` over the chain L319-325.
import { dirname, join, resolve } from 'node:path'
import { readExtendsChain } from '../../internal/tsconfig.ts'
import { type Declined, declined, type InputList, type KeyContext } from './context.ts'

export interface TsconfigInfo {
  readonly path: string
  readonly compilerOptions: Readonly<Record<string, unknown>>
  /** What `paths` entries are relative to, absolute: `baseUrl`, else the config that set `paths`. */
  readonly pathsBase: string | null
  readonly baseUrl: string | null
}

/**
 * Reads `path` and its `extends` chain into `inputs`. A config that can't be read, or whose base
 * can't be found, declines.
 */
export function readTsconfig(
  ctx: KeyContext,
  path: string,
  inputs: InputList,
): TsconfigInfo | Declined {
  let chain: ReturnType<typeof readExtendsChain>
  try {
    chain = readExtendsChain(path, {
      read: (file) => ctx.readText(file),
      exists: (file) => ctx.exists(file),
      resolveModule: (specifier, from) => ctx.resolveBare(specifier, from),
    })
  } catch (error) {
    return declined(error instanceof Error ? error.message : String(error))
  }
  if (chain.missing.length > 0) return declined(chain.missing.join('; '))
  const compilerOptions: Record<string, unknown> = {}
  let pathsBase: string | null = null
  let baseUrl: string | null = null
  for (const link of chain.links) {
    inputs.file(link.path)
    const options: unknown = link.config.compilerOptions
    if (typeof options !== 'object' || options === null) continue
    Object.assign(compilerOptions, options)
    const ownBase: unknown = Reflect.get(options, 'baseUrl')
    if (typeof ownBase === 'string') baseUrl = resolve(dirname(link.path), ownBase)
    if (Reflect.get(options, 'paths') !== undefined) pathsBase = dirname(link.path)
  }
  return { path, compilerOptions, pathsBase: baseUrl ?? pathsBase, baseUrl }
}

/**
 * `ts.findConfigFile(startDir)`: the nearest `tsconfig.json` at or above it. Every candidate that
 * was looked at is recorded, so a config appearing nearer changes the key.
 */
export function findTsconfig(ctx: KeyContext, startDir: string, inputs: InputList): string | null {
  for (let dir = startDir; ; dir = dirname(dir)) {
    const candidate = join(dir, 'tsconfig.json')
    if (ctx.exists(candidate)) return candidate
    inputs.value(`no-tsconfig:${candidate}`, 'absent')
    if (dirname(dir) === dir) return null
  }
}
