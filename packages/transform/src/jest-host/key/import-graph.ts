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
import { parseSync } from 'oxc-parser'
import { walk } from 'oxc-walker'
import { hashParts } from '../../cache/fingerprint.ts'
import type { ImportStore } from '../../cache/import-store.ts'
import { type Declined, declined, type KeyContext } from './context.ts'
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

interface Node {
  readonly hash: string
  readonly edges: readonly string[]
  readonly extra: readonly string[]
}

/** What a graph did, for tests that count work. */
export interface GraphStats {
  /** Files parsed (a file whose imports were memoised or stored isn't). */
  parses: number
}

export interface ImportGraph {
  /** The digest of `entry` and everything it imports, or a decline. */
  digest(entry: string): string | Declined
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
          if (node.source.type === 'Literal' && typeof node.source.value === 'string') {
            found.add(node.source.value)
          }
          return
        case 'CallExpression': {
          const [argument] = node.arguments
          if (
            node.callee.type === 'Identifier' &&
            node.callee.name === 'require' &&
            argument?.type === 'Literal' &&
            typeof argument.value === 'string'
          ) {
            found.add(argument.value)
          }
          return
        }
        case 'TSImportEqualsDeclaration': {
          const reference = node.moduleReference
          if (
            reference.type === 'TSExternalModuleReference' &&
            reference.expression.type === 'Literal' &&
            typeof reference.expression.value === 'string'
          ) {
            found.add(reference.expression.value)
          }
          return
        }
        case 'TSImportType':
          if (node.source.type === 'Literal' && typeof node.source.value === 'string') {
            found.add(node.source.value)
          }
          return
      }
    },
  })
  return [...found]
}

function isRelative(specifier: string): boolean {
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

export function createImportGraph(options: {
  readonly ctx: KeyContext
  readonly store: ImportStore | null
  readonly tsconfig: TsconfigInfo | null
}): ImportGraph {
  const { ctx, store, tsconfig } = options
  const stats: GraphStats = { parses: 0 }
  const specifiersByHash = new Map<string, readonly string[]>()
  const nodes = new Map<string, Node>()
  const done = new Map<string, string>()
  const compilerOptions = tsconfig?.compilerOptions ?? {}
  const suffixes = Array.isArray(compilerOptions.moduleSuffixes)
    ? ['', ...compilerOptions.moduleSuffixes.filter((entry) => typeof entry === 'string')]
    : ['']
  const pathsOption = compilerOptions.paths
  const paths =
    typeof pathsOption === 'object' && pathsOption !== null
      ? Object.entries(pathsOption).filter(
          (entry): entry is [string, string[]] =>
            Array.isArray(entry[1]) && entry[1].every((target) => typeof target === 'string'),
        )
      : []

  function isExternal(path: string): boolean {
    return ctx.realpath(path).split(/[\\/]/).includes('node_modules')
  }

  function expand(base: string): string[] {
    const extension = extname(base)
    const stem = extension === '' ? base : base.slice(0, -extension.length)
    const out = new Set<string>([base, ...(SWAPS[extension] ?? []).map((swap) => stem + swap)])
    for (const suffix of suffixes) {
      for (const ending of SUFFIXES) {
        out.add(base + suffix + ending)
        out.add(join(base, `index${suffix}${ending}`))
      }
    }
    return [...out]
  }

  function existing(base: string): string[] {
    return expand(base).filter((candidate) => ctx.readText(candidate) !== null)
  }

  function edgesOf(specifier: string, from: string): { files: string[]; resolved: boolean } {
    if (BUILTINS.has(specifier) || specifier.startsWith('node:'))
      return { files: [], resolved: true }
    const bases: string[] = []
    if (isRelative(specifier) || isAbsolute(specifier))
      bases.push(resolve(dirname(from), specifier))
    else {
      for (const [pattern, targets] of paths) {
        const star = matchPattern(pattern, specifier)
        if (star === null) continue
        for (const target of targets) {
          bases.push(resolve(tsconfig?.pathsBase ?? dirname(from), target.replace('*', star)))
        }
      }
      if (tsconfig?.baseUrl != null) bases.push(resolve(tsconfig.baseUrl, specifier))
    }
    const files = bases.flatMap(existing)
    let resolved = files.length > 0
    if (!isRelative(specifier) && !isAbsolute(specifier)) {
      const bare = ctx.resolveBare(specifier, from)
      if (bare !== null) {
        resolved = true
        files.push(bare)
      }
    }
    return { files: files.filter((file) => !isExternal(file)), resolved }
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
    specifiersByHash.set(hash, found)
    return found
  }

  function load(path: string): Node {
    const known = nodes.get(path)
    if (known !== undefined) return known
    const text = ctx.readText(path)
    let node: Node
    if (text === null) node = { hash: 'missing', edges: [], extra: [] }
    else {
      const hash = hashParts([text])
      const edges = new Set<string>()
      const extra: string[] = []
      if (SCANNED.test(path)) {
        for (const specifier of specifiersOf(path, text, hash)) {
          const { files, resolved } = edgesOf(specifier, path)
          for (const file of files) edges.add(file)
          if (!resolved) extra.push(`unresolved:${specifier}`)
        }
      }
      node = { hash, edges: [...edges].sort(), extra: extra.sort() }
    }
    nodes.set(path, node)
    return node
  }

  function digest(entry: string): string | Declined {
    if (compilerOptions.rootDirs !== undefined) {
      return declined('the tsconfig sets rootDirs, which changes how imports resolve')
    }
    const known = done.get(entry)
    if (known !== undefined) return known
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
