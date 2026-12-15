// What a transformer's cache key reads of the world, behind one seam: files, the environment, the
// working directory and the Node version. Every key function is pure over a `KeyContext`, so a
// test (or a service that computes keys outside a worker) passes its own, and nothing here needs a
// loaded transformer.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { createResolver } from '@provino/resolver'
import type { Resolver } from '@provino/types'
import { hashParts } from '../../cache/fingerprint.ts'

/** A package found by name: where it is and which version. */
export interface PackageRef {
  readonly name: string
  readonly version: string
  /** The directory holding its `package.json`, real path. */
  readonly dir: string
}

/**
 * The reads a key makes.
 * @internal
 */
export interface KeyContext {
  /** The text of a file, or `null` when it isn't there. */
  readText(path: string): string | null
  exists(path: string): boolean
  /** Whether `path` is a file (not a directory). */
  isFile(path: string): boolean
  realpath(path: string): string
  /** The package `name` as Node's `node_modules` walk finds it from `fromDir`, or `null`. */
  packageNamed(name: string, fromDir: string): PackageRef | null
  /** The nearest `package.json` with a `name` at or above `file`'s directory, or `null`. */
  nearestPackage(file: string): PackageRef | null
  /** A module specifier as TypeScript's resolution finds it from `importer`, or `null`. */
  resolveBare(specifier: string, importer: string): string | null
  /** A specifier as Node's `require.resolve` finds it from `fromDir` (what Babel does), or `null`. */
  resolveRequire(specifier: string, fromDir: string): string | null
  /** The environment now: read at each access, so a variable set after the host was made is seen. */
  readonly env: Readonly<Record<string, string | undefined>>
  readonly cwd: string
  readonly nodeVersion: string
  /** Drops every memo: a file changed. */
  forget(): void
}

/**
 * A recipe's answer when an input can't be decided. The host then loads the transformer and asks
 * its own `getCacheKey`: a key is never guessed.
 * @internal
 */
export interface Declined {
  readonly declined: string
}

/** The directories from `dir` up to the file-system root, nearest first, `dir` included. */
export function* ancestors(dir: string): Generator<string, void, undefined> {
  for (let current = dir; ; current = dirname(current)) {
    yield current
    if (dirname(current) === current) return
  }
}

export function declined(reason: string): Declined {
  return { declined: reason }
}

export function isDeclined(value: unknown): value is Declined {
  return typeof value === 'object' && value !== null && 'declined' in value
}

/** One thing a key read: a file's content, an environment variable, or a plain value. */
export type KeyInput =
  | { readonly kind: 'file'; readonly path: string; readonly hash: string | null }
  | { readonly kind: 'env'; readonly name: string; readonly value: string | null }
  | { readonly kind: 'value'; readonly name: string; readonly value: string }

/** The inputs a recipe reads for everything but one file, and what they hash to. */
export interface InputList {
  readonly inputs: readonly KeyInput[]
  /** Reads (and records) a file; its text, or `null`. */
  file(path: string): string | null
  /**
   * Records an environment variable (set and unset differ). The digest holds the name only: the
   * value is read again each time a key is made (`envParts`).
   */
  env(name: string): string | undefined
  /** Every name `env` was asked for, sorted. */
  readonly envNames: readonly string[]
  value(name: string, value: string): void
  digest(): string
}

/** `name=value` for each of `names`, read from the context's environment now. */
export function envParts(ctx: KeyContext, names: readonly string[]): string[] {
  return names.map((name) => {
    const value = ctx.env[name]
    return value === undefined ? `env:${name}\0unset` : `env:${name}=${value}`
  })
}

export function createInputList(ctx: KeyContext): InputList {
  const inputs: KeyInput[] = []
  const names = new Set<string>()
  return {
    inputs,
    get envNames() {
      return [...names].sort()
    },
    file(path) {
      const text = ctx.readText(path)
      inputs.push({ kind: 'file', path, hash: text === null ? null : hashParts([text]) })
      return text
    },
    env(name) {
      const value = ctx.env[name]
      names.add(name)
      inputs.push({ kind: 'env', name, value: value ?? null })
      return value
    },
    value(name, value) {
      inputs.push({ kind: 'value', name, value })
    },
    digest() {
      return hashParts(
        inputs.filter((input) => input.kind !== 'env').map((input) => JSON.stringify(input)),
      )
    },
  }
}

const TS_EXTENSIONS = [
  '.ts',
  '.tsx',
  '.d.ts',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
]

function readPackage(path: string, text: string | null): PackageRef | null {
  if (text === null) return null
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null) return null
    const name: unknown = Reflect.get(parsed, 'name')
    const version: unknown = Reflect.get(parsed, 'version')
    if (typeof name !== 'string') return null
    return { name, version: typeof version === 'string' ? version : '', dir: dirname(path) }
  } catch {
    return null
  }
}

/**
 * The context of this process. `env`, `cwd` and `nodeVersion` default to the process's own (the
 * environment is read at each access); reads are memoised until `forget`.
 */
export function createKeyContext(
  overrides: {
    readonly env?: Readonly<Record<string, string | undefined>>
    readonly cwd?: string
    readonly nodeVersion?: string
  } = {},
): KeyContext {
  const texts = new Map<string, string | null>()
  const present = new Map<string, boolean>()
  const files = new Map<string, boolean>()
  const real = new Map<string, string>()
  const named = new Map<string, PackageRef | null>()
  const nearest = new Map<string, PackageRef | null>()
  const required = new Map<string, string | null>()
  let resolver: Resolver | null = null
  const cwd = overrides.cwd ?? process.cwd()

  function readText(path: string): string | null {
    let text = texts.get(path)
    if (text === undefined) {
      try {
        text = exists(path) ? readFileSync(path, 'utf8') : null
      } catch {
        text = null
      }
      texts.set(path, text)
    }
    return text
  }

  function exists(path: string): boolean {
    let found = present.get(path)
    if (found === undefined) {
      found = existsSync(path)
      present.set(path, found)
    }
    return found
  }

  function isFile(path: string): boolean {
    let found = files.get(path)
    if (found === undefined) {
      try {
        found = statSync(path).isFile()
      } catch {
        found = false
      }
      files.set(path, found)
    }
    return found
  }

  function realpath(path: string): string {
    let found = real.get(path)
    if (found === undefined) {
      try {
        found = realpathSync(path)
      } catch {
        found = path
      }
      real.set(path, found)
    }
    return found
  }

  function packageNamed(name: string, fromDir: string): PackageRef | null {
    const memo = `${fromDir}\0${name}`
    const cached = named.get(memo)
    if (cached !== undefined) return cached
    let found: PackageRef | null = null
    for (const dir of ancestors(fromDir)) {
      const manifest = join(dir, 'node_modules', name, 'package.json')
      const ref = readPackage(manifest, readText(manifest))
      if (ref !== null) {
        found = { ...ref, dir: realpath(dirname(manifest)) }
        break
      }
    }
    named.set(memo, found)
    return found
  }

  function nearestPackage(file: string): PackageRef | null {
    const start = dirname(file)
    const cached = nearest.get(start)
    if (cached !== undefined) return cached
    let found: PackageRef | null = null
    for (const dir of ancestors(start)) {
      const manifest = join(dir, 'package.json')
      found = readPackage(manifest, readText(manifest))
      if (found !== null) break
    }
    nearest.set(start, found)
    return found
  }

  function resolveBare(specifier: string, importer: string): string | null {
    try {
      resolver ??= createResolver({
        root: cwd,
        mappers: [],
        extensions: TS_EXTENSIONS,
        tsconfig: 'auto',
      })
      const result = resolver.resolve(specifier, {
        importer,
        kind: 'import',
        conditions: ['types', 'node'],
      })
      return result.type === 'file' ? result.path : null
    } catch {
      return null
    }
  }

  function resolveRequire(specifier: string, fromDir: string): string | null {
    const memo = `${fromDir}\0${specifier}`
    const cached = required.get(memo)
    if (cached !== undefined) return cached
    let found: string | null
    try {
      found = createRequire(join(fromDir, 'noop.js')).resolve(specifier)
    } catch {
      found = null
    }
    if (found !== null) required.set(memo, found)
    return found
  }

  return {
    readText,
    exists,
    isFile,
    realpath,
    packageNamed,
    nearestPackage,
    resolveBare,
    resolveRequire,
    get env() {
      return overrides.env ?? process.env
    },
    cwd,
    nodeVersion: overrides.nodeVersion ?? process.version,
    forget() {
      texts.clear()
      present.clear()
      files.clear()
      real.clear()
      named.clear()
      nearest.clear()
      required.clear()
      resolver?.invalidate()
    },
  }
}
