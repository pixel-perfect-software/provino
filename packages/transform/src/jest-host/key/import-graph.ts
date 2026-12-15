// The import closure a ts-jest key needs when it type-checks (no `isolatedModules`): ts-jest's
// language service reads every file the entry reaches, so an edit to a type-only file two imports
// away changes the emitted code and must miss. Read from ts-jest 29.4's `ts-jest-transformer.js`
// L269-288 (the closure is folded into the key) and `legacy/compiler/ts-compiler.js` L100-113 and
// L514-529 (`getResolvedModules`, external libraries dropped).
//
// It is Provino's own resolution, over-approximated: each specifier becomes every file it could be
// (TypeScript's extension swaps, `index`, `moduleSuffixes`, `paths`, `baseUrl`, and a bare name through
// the resolver, kept only outside `node_modules`), so a file appearing, or an existing one changing,
// changes the digest. A real `node_modules` change is the lockfile wipe's (`prepareCache`). Content
// hashes, not mtimes. The digest folds strongly connected components (iterative Tarjan), so a cycle
// costs no more than a chain, and is memoised per component.
import { builtinModules } from 'node:module'
import { dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { walk } from 'oxc-walker'
import { hashParts } from '../../cache/fingerprint.ts'
import type { ImportStore } from '../../cache/import-store.ts'
import { parseSync } from '../../internal/parse-sync.ts'
import { type Declined, declined, type KeyContext } from './context.ts'
import { specifierOf } from './js-config-scan.ts'
import type { TsconfigInfo } from './tsconfig-chain.ts'

const SUFFIXES = ['.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs', '.json']
const SWAPS: Readonly<Record<string, readonly string[]>> = {
  '.js': ['.ts', '.tsx', '.d.ts'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts', '.d.mts'],
  '.cjs': ['.cts', '.d.cts'],
}
const SCANNED = /\.(?:[cm]?[jt]s|[jt]sx|d\.[cm]?ts)$/
const BUILTINS = new Set(builtinModules)

/**
 * The version of `scanSpecifiers`: the import store keeps what a scan found by content, so any change
 * to what it reads (or how) bumps this, and an entry an older scan made is never used.
 */
export const IMPORT_SCANNER_VERSION = '2'

interface Node {
  readonly hash: string
  readonly edges: readonly string[]
  readonly extra: readonly string[]
  /** Why the closure can't be decided from here, or `null`. */
  readonly declined: string | null
}

/** What a graph did, for tests that count work. */
interface GraphStats {
  /** Files parsed (a file whose imports were memoised or stored isn't). */
  parses: number
}

export interface ImportGraph {
  /** The digest of `entry` and everything it imports, or a decline. */
  /** `source` is the entry's text when the caller already has it, so it isn't read again. */
  digest(entry: string, source?: string): string | Declined
  readonly stats: GraphStats
}

const REFERENCE = /^\s*\/\/\/\s*<reference\s+(path|types)\s*=\s*["']([^"']+)["']/gm
const LOOSE = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(["'])([^"'\n]+)\1/g

/**
 * The specifiers a file imports, in every form `ts.preProcessFile` reads: static `import` and
 * `import type`, `export … from`, `export type *`, `import x = require()`, `require()`, `import()`
 * and `import('x').T` types, and `/// <reference path|types>`. A file that doesn't parse is read by
 * pattern, which can only add specifiers.
 */
export function scanSpecifiers(filename: string, text: string): string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(REFERENCE)) {
    const [, kind, value] = match
    if (value === undefined) continue
    found.add(kind === 'path' && !value.startsWith('.') ? `./${value}` : value)
  }
  const parsed = parseSync(filename, text, { sourceType: 'unambiguous' })
  if (parsed.errors.length > 0) {
    for (const match of text.matchAll(LOOSE)) {
      if (match[2] !== undefined) found.add(match[2])
    }
    return [...found]
  }
  const add = (specifier: string | null): void => {
    if (specifier !== null) found.add(specifier)
  }
  walk(parsed.program, {
    enter(node) {
      switch (node.type) {
        case 'ImportDeclaration':
        case 'ExportAllDeclaration':
          found.add(node.source.value)
          return
        case 'ExportNamedDeclaration':
          if (node.source !== null) found.add(node.source.value)
          return
        case 'ImportExpression':
        case 'TSImportType':
          add(specifierOf(node.source))
          return
        case 'CallExpression':
          if (node.callee.type === 'Identifier' && node.callee.name === 'require') {
            add(specifierOf(node.arguments[0]))
          }
          return
        case 'TSImportEqualsDeclaration': {
          const reference = node.moduleReference
          if (reference.type === 'TSExternalModuleReference') add(specifierOf(reference.expression))
          return
        }
      }
    },
  })
  return [...found]
}

export function isRelative(specifier: string): boolean {
  return specifier === '.' || specifier === '..' || /^\.\.?\//.test(specifier)
}

/** Matches a `paths` key (an exact name, or one `*`) and returns what `*` stood for. */
function matchPattern(pattern: string, specifier: string): string | null {
  const star = pattern.indexOf('*')
  if (star === -1) return pattern === specifier ? '' : null
  const head = pattern.slice(0, star)
  const tail = pattern.slice(star + 1)
  return specifier.length >= head.length + tail.length &&
    specifier.startsWith(head) &&
    specifier.endsWith(tail)
    ? specifier.slice(head.length, specifier.length - tail.length)
    : null
}

/** The `paths` entries of a config, as patterns with their targets. */
function pathEntries(compilerOptions: Readonly<Record<string, unknown>>): [string, string[]][] {
  const pathsOption = compilerOptions.paths
  return typeof pathsOption === 'object' && pathsOption !== null
    ? Object.entries(pathsOption).filter(
        (entry): entry is [string, string[]] =>
          Array.isArray(entry[1]) && entry[1].every((target) => typeof target === 'string'),
      )
    : []
}

/** TypeScript's `moduleSuffixes`, in its order; the default is the empty suffix alone. */
export function moduleSuffixesOf(compilerOptions: Readonly<Record<string, unknown>>): string[] {
  const { moduleSuffixes } = compilerOptions
  return Array.isArray(moduleSuffixes)
    ? moduleSuffixes.filter((entry): entry is string => typeof entry === 'string')
    : ['']
}

/**
 * The module paths a non-relative `specifier` imported from `from` could name in the project: each
 * target of a matching `paths` pattern, then `baseUrl`. `matchedPaths` says a pattern matched, so the
 * specifier is a project file and no package.
 */
export function pathBases(
  tsconfig: TsconfigInfo | null,
  specifier: string,
  from: string,
): { readonly bases: string[]; readonly matchedPaths: boolean } {
  const bases: string[] = []
  let matchedPaths = false
  for (const [pattern, targets] of pathEntries(tsconfig?.compilerOptions ?? {})) {
    const star = matchPattern(pattern, specifier)
    if (star === null) continue
    matchedPaths = true
    for (const target of targets) {
      bases.push(resolve(tsconfig?.pathsBase ?? dirname(from), target.replace('*', star)))
    }
  }
  if (tsconfig?.baseUrl != null) bases.push(resolve(tsconfig.baseUrl, specifier))
  return { bases, matchedPaths }
}

/** The most content hashes whose specifiers are remembered at once (the oldest go first). */
const SPECIFIER_MEMO_LIMIT = 20_000

/**
 * What `scanSpecifiers` found, by content hash: it depends on the text alone, so it outlives a
 * graph (and `forget`, which only drops what reads the file system).
 */
const specifiersByHash = new Map<string, readonly string[]>()

function rememberSpecifiers(hash: string, specifiers: readonly string[]): void {
  if (specifiersByHash.size >= SPECIFIER_MEMO_LIMIT) {
    const oldest = specifiersByHash.keys().next()
    if (!oldest.done) specifiersByHash.delete(oldest.value)
  }
  specifiersByHash.set(hash, specifiers)
}

/** The files a directory import's `package.json` names (`types`, `typings`, `main`), and itself. */
function manifestTargets(ctx: KeyContext, directory: string): string[] {
  const manifest = join(directory, 'package.json')
  const text = ctx.readText(manifest)
  if (text === null) return []
  const out = [manifest]
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed === 'object' && parsed !== null) {
      for (const field of ['types', 'typings', 'main']) {
        const value: unknown = Reflect.get(parsed, field)
        if (typeof value === 'string') out.push(resolve(directory, value))
      }
    }
  } catch {
    // A manifest that doesn't parse is still an edge: its content is hashed.
  }
  return out
}

/**
 * The files a module path `base` (an extension-less or swapped one) could be, as TypeScript probes
 * them: the extension swaps, each `moduleSuffixes` entry with every ending, a directory's `index`
 * files, and what its `package.json` names. Both the cache key's import closure and the stand-in's
 * guards resolve through it, so they agree on what a specifier is.
 */
export function moduleCandidates(
  ctx: KeyContext,
  base: string,
  suffixes: readonly string[],
): string[] {
  const extension = extname(base)
  const stem = extension === '' ? base : base.slice(0, -extension.length)
  const out = new Set<string>([base, ...(SWAPS[extension] ?? []).map((swap) => stem + swap)])
  // A directory's `index` files can only exist when the directory does.
  const isDirectory = ctx.exists(base)
  for (const suffix of suffixes) {
    for (const ending of SUFFIXES) {
      out.add(base + suffix + ending)
      if (isDirectory) out.add(join(base, `index${suffix}${ending}`))
    }
  }
  for (const target of manifestTargets(ctx, base)) {
    out.add(target)
    const targetExtension = extname(target)
    const targetStem = targetExtension === '' ? target : target.slice(0, -targetExtension.length)
    for (const swap of SWAPS[targetExtension] ?? []) out.add(targetStem + swap)
    for (const ending of SUFFIXES) {
      out.add(target + ending)
      out.add(join(target, `index${ending}`))
    }
  }
  return [...out]
}

/** Empties the content-hash memo, for a test that counts parses. @internal */
export function resetSpecifierMemo(): void {
  specifiersByHash.clear()
}

export function createImportGraph(options: {
  readonly ctx: KeyContext
  readonly store: ImportStore | null
  readonly tsconfig: TsconfigInfo | null
}): ImportGraph {
  const { ctx, store, tsconfig } = options
  const stats: GraphStats = { parses: 0 }
  const seeded = new Map<string, string>()
  const nodes = new Map<string, Node>()
  const done = new Map<string, string>()
  const compilerOptions = tsconfig?.compilerOptions ?? {}
  // The graph over-approximates: the empty suffix is tried whatever the config says.
  const suffixes = ['', ...moduleSuffixesOf(compilerOptions).filter((entry) => entry !== '')]

  function isExternal(path: string): boolean {
    return ctx.realpath(path).split(/[\\/]/).includes('node_modules')
  }

  function existing(base: string): string[] {
    return moduleCandidates(ctx, base, suffixes).filter(
      (candidate) => ctx.readText(candidate) !== null,
    )
  }

  /**
   * The files `specifier` could be. A relative or `paths`-matched one that is no file at all is a
   * decline (a file could appear, and the closure would not know where from); a bare package that
   * is not installed is only a marker, since where it would appear is the lockfile's.
   */
  function edgesOf(
    specifier: string,
    from: string,
  ): { files: string[]; resolved: boolean; declined: string | null } {
    if (BUILTINS.has(specifier) || specifier.startsWith('node:')) {
      return { files: [], resolved: true, declined: null }
    }
    const local = isRelative(specifier) || isAbsolute(specifier)
    const { bases, matchedPaths } = local
      ? { bases: [resolve(dirname(from), specifier)], matchedPaths: false }
      : pathBases(tsconfig, specifier, from)
    const files = bases.flatMap(existing)
    let resolved = files.length > 0
    if (!local) {
      const bare = ctx.resolveBare(specifier, from)
      if (bare !== null) {
        resolved = true
        files.push(bare)
      }
    }
    const missing = (local || matchedPaths) && !resolved
    return {
      files: files.filter((file) => !isExternal(file)),
      resolved,
      declined: missing ? `${specifier} imported by ${from} resolves to no file` : null,
    }
  }

  function specifiersOf(path: string, text: string, hash: string): readonly string[] {
    const known = specifiersByHash.get(hash)
    if (known !== undefined) return known
    let found = store?.get(hash) ?? null
    if (found === null) {
      stats.parses++
      found = scanSpecifiers(path, text)
      store?.set(hash, found)
    }
    rememberSpecifiers(hash, found)
    return found
  }

  function load(path: string): Node {
    const known = nodes.get(path)
    if (known !== undefined) return known
    const text = seeded.get(path) ?? ctx.readText(path)
    let node: Node
    if (text === null) node = { hash: 'missing', edges: [], extra: [], declined: null }
    else {
      const hash = hashParts([text])
      const edges = new Set<string>()
      const extra: string[] = []
      let reason: string | null = null
      if (SCANNED.test(path)) {
        for (const specifier of specifiersOf(path, text, hash)) {
          const { files, resolved, declined: missing } = edgesOf(specifier, path)
          for (const file of files) edges.add(file)
          if (missing !== null) reason ??= missing
          else if (!resolved) extra.push(`unresolved:${specifier}`)
        }
      }
      node = { hash, edges: [...edges].sort(), extra: extra.sort(), declined: reason }
    }
    nodes.set(path, node)
    return node
  }

  function digest(entry: string, source?: string): string | Declined {
    if (compilerOptions.rootDirs !== undefined) {
      return declined('the tsconfig sets rootDirs, which changes how imports resolve')
    }
    if (compilerOptions.customConditions !== undefined) {
      return declined('the tsconfig sets customConditions, which changes how packages resolve')
    }
    const known = done.get(entry)
    if (known !== undefined) return known
    if (source !== undefined && !nodes.has(entry)) seeded.set(entry, source)
    const index = new Map<string, number>()
    const low = new Map<string, number>()
    const onStack = new Set<string>()
    const stack: string[] = []
    const work: { path: string; next: number }[] = []
    let counter = 0
    const start = (path: string): void => {
      index.set(path, counter)
      low.set(path, counter)
      counter++
      stack.push(path)
      onStack.add(path)
      work.push({ path, next: 0 })
    }
    start(entry)
    while (work.length > 0) {
      const frame = work[work.length - 1]
      if (frame === undefined) break
      const node = load(frame.path)
      if (node.declined !== null) return declined(node.declined)
      const target = node.edges[frame.next]
      if (target !== undefined) {
        frame.next++
        if (done.has(target)) continue
        if (!index.has(target)) start(target)
        else if (onStack.has(target)) {
          low.set(frame.path, Math.min(low.get(frame.path) ?? 0, index.get(target) ?? 0))
        }
        continue
      }
      work.pop()
      const mine = low.get(frame.path) ?? 0
      if (mine === index.get(frame.path)) {
        const members: string[] = []
        for (let member = stack.pop(); member !== undefined; member = stack.pop()) {
          onStack.delete(member)
          members.push(member)
          if (member === frame.path) break
        }
        members.sort()
        const inside = new Set(members)
        const successors = new Set<string>()
        for (const member of members) {
          for (const edge of load(member).edges) {
            const found = inside.has(edge) ? undefined : done.get(edge)
            if (found !== undefined) successors.add(found)
          }
        }
        const value = hashParts([
          ...members.map((member) => {
            const node = load(member)
            return [member, node.hash, ...node.extra].join('\0')
          }),
          '->',
          ...[...successors].sort(),
        ])
        for (const member of members) done.set(member, value)
      }
      const parent = work[work.length - 1]
      if (parent !== undefined) {
        low.set(parent.path, Math.min(low.get(parent.path) ?? 0, mine))
      }
    }
    return done.get(entry) ?? declined(`the import graph of ${entry} could not be walked`)
  }

  return { digest, stats }
}
