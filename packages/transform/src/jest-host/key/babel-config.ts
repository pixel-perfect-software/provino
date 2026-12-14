// What Babel reads to decide a file's options, as inputs a key can hash without running Babel.
// Read from @babel/core 7.29's `config/files/configuration.js` (root config names L58, `config/config-chain.js` (the `configFile` option L64-66, `babelrc` and
// `babelrcRoots` L69-98), `config/helpers/environment.js` L8 (`envName` is `BABEL_ENV || NODE_ENV`)
// and `config/partial.js` L81 (`targets` come from browserslist, `browserslist.ts`).
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { hashParts } from '../../cache/fingerprint.ts'
import {
  BROWSERSLIST_ENV_NAMES,
  browserslistEnvFiles,
  createBrowserslistDigest,
  manifestPart,
} from './browserslist.ts'
import {
  createInputList,
  type Declined,
  declined,
  envParts,
  type InputList,
  isDeclined,
  type KeyContext,
  type PackageRef,
} from './context.ts'
import {
  insideNodeModules,
  recordBabelItem,
  recordResolved,
  resolveBabelExtends,
  scanJsConfig,
} from './js-config-scan.ts'
import { parseLenientJson } from './jsonc.ts'
import { asRecord } from './recipe.ts'
import { createUpwardDigest } from './upward.ts'

/** @babel/core 7.29's `ROOT_CONFIG_FILENAMES` (`configuration.js` L58), in its order. */
export const ROOT_CONFIG_NAMES: readonly string[] = [
  'babel.config.js',
  'babel.config.cjs',
  'babel.config.mjs',
  'babel.config.json',
  'babel.config.cts',
  'babel.config.ts',
  'babel.config.mts',
]
const RELATIVE_CONFIG_NAMES = [
  '.babelrc',
  '.babelrc.js',
  '.babelrc.cjs',
  '.babelrc.mjs',
  '.babelrc.json',
  '.babelrc.cts',
  '.babelignore',
]

/** The environment variables Babel and browserslist read. */
const BABEL_ENV_NAMES: readonly string[] = ['NODE_ENV', 'BABEL_ENV', ...BROWSERSLIST_ENV_NAMES]

/** What the transformer's options (and the project) tell Babel's discovery. */
export interface BabelDiscovery {
  readonly options: Readonly<Record<string, unknown>> | null
  /** Babel's `cwd`: the options' own, else Jest's `config.cwd`. Relative paths of the options start here. */
  readonly cwd: string
  /** Babel's `root`: the options' own (against `cwd`), else the project's `rootDir`. */
  readonly root: string
}

/**
 * Babel's `cwd` and `root` for babel-jest's merged options (`index.js` L225-228: Jest's `cwd` and
 * `rootDir` first, the transformer's options over them) and `partial.js` L60-61 (the root is resolved
 * against the cwd).
 */
export function babelDiscovery(
  ctx: KeyContext,
  options: Readonly<Record<string, unknown>> | null,
  config: { readonly rootDir: string; readonly cwd: string },
): BabelDiscovery {
  const cwd = resolve(ctx.cwd, typeof options?.cwd === 'string' ? options.cwd : config.cwd)
  const root = resolve(cwd, typeof options?.root === 'string' ? options.root : config.rootDir)
  return { options, cwd, root }
}

function isJsConfig(path: string): boolean {
  return /\.[cm]?[jt]s$/.test(path)
}

function recordNamed(
  ctx: KeyContext,
  inputs: InputList,
  kind: 'plugin' | 'preset',
  entries: unknown,
  dir: string,
  seen: Set<string>,
): Declined | null {
  if (!Array.isArray(entries)) return null
  for (const entry of entries) {
    const name: unknown = Array.isArray(entry) ? entry[0] : entry
    if (typeof name !== 'string') continue
    const failed = recordBabelItem(ctx, inputs, kind, name, dir, seen)
    if (failed !== null) return failed
  }
  return null
}

/**
 * The plugins, presets and `extends` of an options object read from JSON (a config file, the
 * `babel` key of a `package.json`, the transformer's options), and of its `env` and `overrides`.
 * Names resolve from `dir`, the way Babel resolves them for that source.
 */
export function recordBabelOptions(
  ctx: KeyContext,
  inputs: InputList,
  options: unknown,
  dir: string,
  seen: Set<string>,
): Declined | null {
  const record = asRecord(options)
  if (record === null) return null
  const failed =
    recordNamed(ctx, inputs, 'plugin', record.plugins, dir, seen) ??
    recordNamed(ctx, inputs, 'preset', record.presets, dir, seen)
  if (failed !== null) return failed
  if (typeof record.extends === 'string') {
    const resolved = resolveBabelExtends(ctx, record.extends, dir)
    if (resolved === null)
      return declined(`extends ${record.extends} cannot be resolved from ${dir}`)
    const real = ctx.realpath(resolved)
    if (insideNodeModules(real)) {
      return recordResolved(ctx, inputs, `extends:${record.extends}@${dir}`, real, seen)
    }
    const inner = recordConfigFile(ctx, real, inputs, seen)
    if (inner !== null) return inner
  }
  for (const nested of Object.values(asRecord(record.env) ?? {})) {
    const inner = recordBabelOptions(ctx, inputs, nested, dir, seen)
    if (inner !== null) return inner
  }
  if (Array.isArray(record.overrides)) {
    for (const nested of record.overrides) {
      const inner = recordBabelOptions(ctx, inputs, nested, dir, seen)
      if (inner !== null) return inner
    }
  }
  return null
}

/** One config file: its content, and what it names (plugins, presets, `extends`, what a script reads). */
function recordConfigFile(
  ctx: KeyContext,
  path: string,
  inputs: InputList,
  seen: Set<string>,
): Declined | null {
  if (seen.has(path)) return null
  if (isJsConfig(path)) return scanJsConfig(ctx, path, inputs, seen)
  seen.add(path)
  const text = inputs.file(path)
  if (text === null || basename(path) === '.babelignore') return null
  const parsed = parseLenientJson(text)
  if (parsed === undefined) return declined(`${path} cannot be parsed`)
  return recordBabelOptions(ctx, inputs, parsed, dirname(path), seen)
}

/** `@babel/helper-compilation-targets`'s `browserslist` and `caniuse-lite`, as inputs. */
function recordBrowserslistPackages(
  ctx: KeyContext,
  inputs: InputList,
  core: PackageRef,
): Declined | null {
  const helper = ctx.packageNamed('@babel/helper-compilation-targets', core.dir)
  if (helper === null) return declined('@babel/helper-compilation-targets cannot be found')
  inputs.value('@babel/helper-compilation-targets', helper.version)
  const browserslist = ctx.packageNamed('browserslist', helper.dir)
  if (browserslist === null) return declined('browserslist cannot be found')
  inputs.value('browserslist', browserslist.version)
  const caniuse =
    ctx.packageNamed('caniuse-lite', helper.dir) ??
    ctx.packageNamed('caniuse-lite', browserslist.dir)
  if (caniuse === null) return declined('caniuse-lite cannot be found')
  inputs.value('caniuse-lite', caniuse.version)
  return null
}

/**
 * Records, into `inputs`, the Babel inputs that don't depend on the file: the environment, the
 * browserslist packages, the plugins and presets the options name, the root config (or the
 * `configFile` the options name) and what it names. `core` is the `@babel/core` that will run.
 */
export function recordBabelBase(
  ctx: KeyContext,
  inputs: InputList,
  { options, root, cwd }: BabelDiscovery,
  core: PackageRef,
): Declined | null {
  for (const name of BABEL_ENV_NAMES) inputs.env(name)
  inputs.value('babel-root', root)
  inputs.value('babel-cwd', cwd)
  const packages = recordBrowserslistPackages(ctx, inputs, core)
  if (packages !== null) return packages
  const seen = new Set<string>()
  // The options' own plugins and presets resolve from the cwd (`config-chain.js` L56-59).
  const programmatic = recordBabelOptions(ctx, inputs, options, cwd, seen)
  if (programmatic !== null) return programmatic
  if (typeof options?.browserslistConfigFile === 'string') {
    inputs.file(resolve(ctx.cwd, options.browserslistConfigFile))
  }
  const configFile = options?.configFile
  if (configFile === false) return null
  const rootMode = options?.rootMode
  const files: string[] = []
  if (typeof configFile === 'string') {
    // `config-chain.js` L63-64: `loadConfig(configFile, context.cwd)`.
    const resolved = isAbsolute(configFile) ? configFile : ctx.resolveRequire(configFile, cwd)
    if (resolved === null)
      return declined(`the configFile ${configFile} cannot be resolved from ${cwd}`)
    files.push(resolved)
  } else {
    const directories = [root]
    if (rootMode === 'upward' || rootMode === 'upward-optional') {
      for (let directory = root; dirname(directory) !== directory; ) {
        directory = dirname(directory)
        directories.push(directory)
      }
    }
    for (const directory of directories) {
      for (const name of ROOT_CONFIG_NAMES) files.push(join(directory, name))
    }
  }
  for (const file of files) {
    if (ctx.readText(file) === null) {
      inputs.file(file)
      continue
    }
    const failed = recordConfigFile(ctx, file, inputs, seen)
    if (failed !== null) return failed
  }
  return null
}

/**
 * The per-file part: the `.babelrc*` and `.babelignore` files from the file's directory up to its
 * package root, the `babel` key of those `package.json` files, and the browserslist config above
 * the file and above Babel's root. Memoised per directory; the environment variables the files
 * read are read again for each key.
 */
export function createBabelFileKeyer(
  ctx: KeyContext,
  { options, root }: BabelDiscovery,
): (filename: string) => readonly string[] | Declined {
  const useBabelrc = options?.babelrc !== false
  const envByDirectory = new Map<string, readonly string[]>()
  const own = createUpwardDigest((directory) => {
    const parts: string[] = []
    const names = new Set<string>()
    for (const name of RELATIVE_CONFIG_NAMES) {
      const path = join(directory, name)
      const text = ctx.readText(path)
      if (text === null) {
        parts.push('-')
        continue
      }
      const scratch = createInputList(ctx)
      const failed = recordConfigFile(ctx, path, scratch, new Set())
      if (failed !== null) return failed
      for (const envName of scratch.envNames) names.add(envName)
      parts.push(scratch.digest())
    }
    const manifest = manifestPart(ctx, directory)
    if (isDeclined(manifest)) return manifest
    parts.push(manifest)
    // The `babel` key of a `package.json` names plugins like any config.
    const packageText = ctx.readText(join(directory, 'package.json'))
    if (packageText !== null) {
      const scratch = createInputList(ctx)
      const babel = asRecord(asRecord(parseLenientJson(packageText))?.babel)
      const failed = recordBabelOptions(ctx, scratch, babel, directory, new Set())
      if (failed !== null) return failed
      parts.push(scratch.digest())
    }
    envByDirectory.set(directory, [...names].sort())
    return hashParts(parts)
  })
  const browserslist = createBrowserslistDigest(ctx)
  const packageRoots = new Map<string, string | null>()
  function packageRoot(directory: string): string | null {
    const known = packageRoots.get(directory)
    if (known !== undefined) return known
    let found: string | null = null
    for (let dir = directory; ; dir = dirname(dir)) {
      if (ctx.exists(join(dir, 'package.json'))) {
        found = dir
        break
      }
      if (dirname(dir) === dir) break
    }
    packageRoots.set(directory, found)
    return found
  }
  return (filename) => {
    const directory = dirname(filename)
    const parts: string[] = []
    if (useBabelrc) {
      const stop = packageRoot(directory)
      const relative = own(directory, stop)
      if (isDeclined(relative)) return relative
      parts.push(relative)
      const names = new Set<string>()
      for (let dir = directory; ; dir = dirname(dir)) {
        for (const name of envByDirectory.get(dir) ?? []) names.add(name)
        if (dir === stop || dirname(dir) === dir) break
      }
      parts.push(...envParts(ctx, [...names].sort()))
    }
    // browserslist reads from Babel's root (`partial.js` L81) and, for what `caniuse` stats ask of
    // the file's own tree, from the file's directory too.
    for (const start of [directory, root]) {
      const targets = browserslist(start, null)
      if (isDeclined(targets)) return targets
      parts.push(targets)
    }
    const files = browserslistEnvFiles(ctx)
    if (isDeclined(files)) return files
    parts.push(...files)
    return parts
  }
}
