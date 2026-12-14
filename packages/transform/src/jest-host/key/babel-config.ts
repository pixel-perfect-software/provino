// What Babel reads to decide a file's options, as inputs a key can hash without running Babel.
// Read from @babel/core 7.29's `config/files/configuration.js` (root config names L58, relative
// `.babelrc*` L59, `.babelignore` L60, `findConfigUpwards` L152-160, the `babel` key of
// `package.json` L173), `config/config-chain.js` (the `configFile` option L64-66, `babelrc` and
// `babelrcRoots` L69-98), `config/helpers/environment.js` L8 (`envName` is `BABEL_ENV || NODE_ENV`)
// and `config/partial.js` L81 (`targets` come from browserslist, `browserslist.ts`).
import { dirname, join, resolve } from 'node:path'
import { hashParts } from '../../cache/fingerprint.ts'
import { BROWSERSLIST_ENV_NAMES, createBrowserslistDigest, manifestPart } from './browserslist.ts'
import {
  createInputList,
  type Declined,
  type InputList,
  isDeclined,
  type KeyContext,
} from './context.ts'
import { scanJsConfig } from './js-config-scan.ts'
import { createUpwardDigest } from './upward.ts'

const ROOT_CONFIG_NAMES = [
  'babel.config.json',
  'babel.config.js',
  'babel.config.cjs',
  'babel.config.mjs',
  'babel.config.cts',
]
const RELATIVE_CONFIG_NAMES = [
  '.babelrc',
  '.babelrc.json',
  '.babelrc.js',
  '.babelrc.cjs',
  '.babelrc.mjs',
  '.babelrc.cts',
  '.babelignore',
]

/** The environment variables Babel and browserslist read. */
export const BABEL_ENV_NAMES: readonly string[] = [
  'NODE_ENV',
  'BABEL_ENV',
  ...BROWSERSLIST_ENV_NAMES,
]

/** What the transformer's options (and the project) tell Babel's discovery. */
export interface BabelDiscovery {
  readonly options: Readonly<Record<string, unknown>> | null
  /** Babel's `root`: the project's `rootDir` unless the options say otherwise. */
  readonly root: string
}

function isJsConfig(path: string): boolean {
  return /\.[cm]?[jt]s$/.test(path)
}

/** `extends` entries of a JSON or JSON5 config, as written. */
function extendsOf(text: string): string[] {
  const found: string[] = []
  for (const match of text.matchAll(/["']?extends["']?\s*:\s*["']([^"']+)["']/g)) {
    if (match[1] !== undefined) found.push(match[1])
  }
  return found
}

/** One config file: its content, its `extends` chain, and for a JS config what it reads. */
function recordConfigFile(
  ctx: KeyContext,
  path: string,
  inputs: InputList,
  seen: Set<string> = new Set(),
): Declined | null {
  if (seen.has(path)) return null
  seen.add(path)
  if (isJsConfig(path)) return scanJsConfig(ctx, path, inputs, new Set())
  const text = inputs.file(path)
  if (text === null) return null
  // JSON5 and commented JSON are not parsed: the content is hashed, the `extends` read by pattern.
  for (const specifier of extendsOf(text)) {
    if (!specifier.startsWith('.')) continue
    const inner = recordConfigFile(ctx, resolve(dirname(path), specifier), inputs, seen)
    if (inner !== null) return inner
  }
  return null
}

/**
 * Records, into `inputs`, the Babel inputs that don't depend on the file: the environment, the root
 * config (or the `configFile` the options name) and its `extends` chain.
 */
export function recordBabelBase(
  ctx: KeyContext,
  inputs: InputList,
  { options, root }: BabelDiscovery,
): Declined | null {
  for (const name of BABEL_ENV_NAMES) inputs.env(name)
  inputs.value('babel-root', root)
  const configFile = options?.configFile
  if (configFile === false) return null
  const rootMode = options?.rootMode
  const files: string[] = []
  if (typeof configFile === 'string') files.push(resolve(root, configFile))
  else {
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
    const failed = recordConfigFile(ctx, file, inputs)
    if (failed !== null) return failed
  }
  return null
}

/**
 * The per-file part: the `.babelrc*` and `.babelignore` files from the file's directory up to its
 * package root, the `babel` key of those `package.json` files, and the browserslist config above
 * the file. Memoised per directory.
 */
export function createBabelFileKeyer(
  ctx: KeyContext,
  { options }: BabelDiscovery,
): (filename: string) => readonly string[] | Declined {
  const useBabelrc = options?.babelrc !== false
  const own = createUpwardDigest((directory) => {
    const parts: string[] = []
    for (const name of RELATIVE_CONFIG_NAMES) {
      const path = join(directory, name)
      const text = ctx.readText(path)
      if (text === null) {
        parts.push('-')
        continue
      }
      const scratch = createInputList(ctx)
      const failed = recordConfigFile(ctx, path, scratch)
      if (failed !== null) return failed
      parts.push(scratch.digest())
    }
    const manifest = manifestPart(ctx, directory)
    if (isDeclined(manifest)) return manifest
    parts.push(manifest)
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
      const relative = own(directory, packageRoot(directory))
      if (isDeclined(relative)) return relative
      parts.push(relative)
    }
    const targets = browserslist(directory, null)
    if (isDeclined(targets)) return targets
    parts.push(targets)
    return parts
  }
}
