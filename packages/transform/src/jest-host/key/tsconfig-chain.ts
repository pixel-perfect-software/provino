// A tsconfig as TypeScript sees it for a key: the `extends` chain (every file's text is an input),
// the merged `compilerOptions`, and where `paths` and `baseUrl` are relative to. Read from ts-jest
// 29.4's `legacy/config/config-set.js`: `tsconfig` option L509-533 (`<rootDir>` expanded L588-602),
// `ts.findConfigFile(rootDir)` upward, then `parseJsonConfigFileContent` over the chain L319-325.
import { dirname, join, resolve } from 'node:path'
import { readExtendsChain } from '../../internal/tsconfig.ts'
import { type Declined, declined, type InputList, type KeyContext } from './context.ts'

export interface TsconfigInfo {
  /** The config ts-jest loads, or `null` when there is none (a project with no `tsconfig.json`). */
  readonly path: string | null
  /** What `${configDir}` stands for: the loaded config's directory, else `rootDir`. */
  readonly configDir: string
  readonly compilerOptions: Readonly<Record<string, unknown>>
  /** What `paths` entries are relative to, absolute: `baseUrl`, else the config that set `paths`. */
  readonly pathsBase: string | null
  readonly baseUrl: string | null
}

function substitute(value: string, configDir: string): string {
  return value.replaceAll('${configDir}', configDir)
}

/** `paths`, `moduleSuffixes` and `baseUrl` with `${configDir}` replaced (TypeScript 5.5). */
function withConfigDir(
  options: Record<string, unknown>,
  configDir: string,
): Record<string, unknown> {
  const out = { ...options }
  if (typeof out.baseUrl === 'string') out.baseUrl = substitute(out.baseUrl, configDir)
  if (Array.isArray(out.moduleSuffixes)) {
    out.moduleSuffixes = out.moduleSuffixes.map((entry: unknown) =>
      typeof entry === 'string' ? substitute(entry, configDir) : entry,
    )
  }
  const paths = out.paths
  if (typeof paths === 'object' && paths !== null) {
    out.paths = Object.fromEntries(
      Object.entries(paths).map(([key, targets]: [string, unknown]) => [
        key,
        Array.isArray(targets)
          ? targets.map((target: unknown) =>
              typeof target === 'string' ? substitute(target, configDir) : target,
            )
          : targets,
      ]),
    )
  }
  return out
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
  const configDir = dirname(path)
  const compilerOptions: Record<string, unknown> = {}
  let pathsBase: string | null = null
  let baseUrl: string | null = null
  for (const link of chain.links) {
    inputs.file(link.path)
    const options: unknown = link.config.compilerOptions
    if (typeof options !== 'object' || options === null) continue
    Object.assign(compilerOptions, options)
    const ownBase: unknown = Reflect.get(options, 'baseUrl')
    if (typeof ownBase === 'string') {
      baseUrl = resolve(dirname(link.path), substitute(ownBase, configDir))
    }
    if (Reflect.get(options, 'paths') !== undefined) pathsBase = dirname(link.path)
  }
  return {
    path,
    configDir,
    compilerOptions: withConfigDir(compilerOptions, configDir),
    pathsBase: baseUrl ?? pathsBase,
    baseUrl,
  }
}

/** The result of loading no config: ts-jest starts from empty options and `rootDir` as the base. */
export function emptyTsconfig(rootDir: string): TsconfigInfo {
  return {
    path: null,
    configDir: rootDir,
    compilerOptions: {},
    pathsBase: null,
    baseUrl: null,
  }
}

/**
 * ts-jest's inline `tsconfig` object (config-set.js L528-531): its options replace the config's
 * after the chain is merged, and a `baseUrl` or `paths` in it is relative to the config's
 * directory (`rootDir` when there is no config).
 */
export function mergeInlineOptions(
  info: TsconfigInfo,
  inline: Readonly<Record<string, unknown>>,
): TsconfigInfo {
  const options = withConfigDir({ ...inline }, info.configDir)
  let baseUrl = info.baseUrl
  let pathsBase = info.pathsBase
  if (typeof options.baseUrl === 'string') {
    baseUrl = resolve(info.configDir, options.baseUrl)
    pathsBase = baseUrl
  } else if (options.paths !== undefined && baseUrl === null) pathsBase = info.configDir
  return {
    ...info,
    compilerOptions: { ...info.compilerOptions, ...options },
    pathsBase,
    baseUrl,
  }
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
