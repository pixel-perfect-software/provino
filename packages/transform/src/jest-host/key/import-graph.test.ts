// The import closure digest: what a ts-jest key adds so an edit to a file the entry only reaches
// through types still misses.
import { mkdirSync, symlinkSync } from 'node:fs'
import { dirname } from 'node:path'
import { afterAll, describe, expect, test } from 'provino'
import { createImportStore } from '../../cache/import-store.ts'
import { createKeyContext, isDeclined } from './context.ts'
import {
  createImportGraph,
  IMPORT_SCANNER_VERSION,
  resetSpecifierMemo,
  scanSpecifiers,
} from './import-graph.ts'
import { makeTree, type Tree } from './test-support.ts'
import type { TsconfigInfo } from './tsconfig-chain.ts'

const trees: Tree[] = []
afterAll(() => {
  for (const tree of trees) tree.cleanup()
})

function digestOf(
  tree: Tree,
  entry: string,
  options: { tsconfig?: TsconfigInfo | null; store?: ReturnType<typeof createImportStore> } = {},
): string {
  const graph = createImportGraph({
    ctx: createKeyContext({ cwd: tree.root, env: {} }),
    store: options.store ?? null,
    tsconfig: options.tsconfig ?? null,
  })
  const digest = graph.digest(tree.path(entry))
  if (isDeclined(digest)) throw new Error(digest.declined)
  return digest
}

function tree(files: Record<string, string>): Tree {
  const made = makeTree(files)
  trees.push(made)
  return made
}

describe('scanSpecifiers', () => {
  test('reads every form ts.preProcessFile reads', () => {
    const found = scanSpecifiers(
      'x.ts',
      [
        '/// <reference path="./ref.d.ts" />',
        '/// <reference types="node" />',
        "import a from './a'",
        "import type { T } from './t'",
        "export * from './e'",
        "export type * from './et'",
        "export { x } from './ex'",
        "import q = require('./q')",
        "const r = require('./r')",
        "const d = import('./d')",
        "type U = import('./ti').X",
        "let z: typeof import('./tt')",
        "import('./' + name)",
      ].join('\n'),
    )
    expect(found.sort()).toEqual(
      [
        './ref.d.ts',
        'node',
        './a',
        './t',
        './e',
        './et',
        './ex',
        './q',
        './r',
        './d',
        './ti',
        './tt',
      ].sort(),
    )
  })

  test('a file that does not parse is read by pattern, which can only add', () => {
    expect(scanSpecifiers('x.ts', "import { from './a'\nrequire('./b')")).toEqual(
      expect.arrayContaining(['./a', './b']),
    )
  })
})

describe('closure digest', () => {
  test('a type-only file two hops away changes the digest', () => {
    const t = tree({
      'a.ts': "export * from './b'\n",
      'b.ts': "export type { T } from './types'\n",
      'types.ts': 'export type T = string\n',
    })
    const before = digestOf(t, 'a.ts')
    expect(digestOf(t, 'a.ts')).toBe(before)
    t.put('types.ts', 'export type T = number\n')
    expect(digestOf(t, 'a.ts')).not.toBe(before)
  })

  test('a cycle is walked once and each member reaches the others', () => {
    const t = tree({
      'a.ts': "import './b'\n",
      'b.ts': "import './c'\n",
      'c.ts': "import './a'\nimport './leaf'\n",
      'leaf.ts': 'export {}\n',
    })
    const before = digestOf(t, 'a.ts')
    t.put('leaf.ts', 'export const x = 1\n')
    expect(digestOf(t, 'a.ts')).not.toBe(before)
    const afterLeaf = digestOf(t, 'b.ts')
    t.put('a.ts', "import './b'\n// edited\n")
    expect(digestOf(t, 'b.ts')).not.toBe(afterLeaf)
  })

  test('.js specifiers find .ts files, and index files, and moduleSuffixes', () => {
    const t = tree({
      'a.ts': "import './b.js'\nimport './dir'\nimport './c'\n",
      'b.ts': 'export {}\n',
      'dir/index.ts': 'export {}\n',
      'c.ios.ts': 'export {}\n',
    })
    const options = { tsconfig: info({ moduleSuffixes: ['.ios', ''] }, t) }
    const before = digestOf(t, 'a.ts', options)
    for (const [file, text] of [
      ['b.ts', 'export const b = 1\n'],
      ['dir/index.ts', 'export const d = 1\n'],
      ['c.ios.ts', 'export const c = 1\n'],
    ] as const) {
      t.put(file, text)
      expect(digestOf(t, 'a.ts', options)).not.toBe(digestOf(tree({ 'a.ts': 'x' }), 'a.ts'))
    }
    expect(digestOf(t, 'a.ts', options)).not.toBe(before)
  })

  test('a file created where a baseUrl import pointed at nothing changes the digest', () => {
    const t = tree({ 'a.ts': "import 'missing'\n" })
    const options = { tsconfig: info({ baseUrl: '.' }, t) }
    const before = digestOf(t, 'a.ts', options)
    t.put('missing.ts', 'export {}\n')
    expect(digestOf(t, 'a.ts', options)).not.toBe(before)
  })

  test('tsconfig paths and baseUrl map specifiers to files', () => {
    const t = tree({
      'a.ts': "import '@lib/x'\nimport 'shared/y'\n",
      'lib/x.ts': 'export {}\n',
      'shared/y.ts': 'export {}\n',
    })
    const options = {
      tsconfig: info({ paths: { '@lib/*': ['./lib/*'] }, baseUrl: '.' }, t, t.root),
    }
    const before = digestOf(t, 'a.ts', options)
    t.put('lib/x.ts', 'export const x = 1\n')
    const mid = digestOf(t, 'a.ts', options)
    expect(mid).not.toBe(before)
    t.put('shared/y.ts', 'export const y = 1\n')
    expect(digestOf(t, 'a.ts', options)).not.toBe(mid)
  })

  test('node_modules is out of the closure; a workspace link is in it', () => {
    const t = tree({
      'app/a.ts': "import 'dep'\nimport 'linked'\n",
      'app/node_modules/dep/package.json': JSON.stringify({
        name: 'dep',
        main: 'index.js',
        types: 'index.d.ts',
      }),
      'app/node_modules/dep/index.d.ts': 'export {}\n',
      'libs/linked/package.json': JSON.stringify({ name: 'linked', types: 'index.d.ts' }),
      'libs/linked/index.d.ts': 'export {}\n',
    })
    mkdirSync(dirname(t.path('app/node_modules/linked')), { recursive: true })
    symlinkSync(t.path('libs/linked'), t.path('app/node_modules/linked'))
    const before = digestOf(t, 'app/a.ts')
    t.put('app/node_modules/dep/index.d.ts', 'export const changed = 1\n')
    expect(digestOf(t, 'app/a.ts')).toBe(before)
    t.put('libs/linked/index.d.ts', 'export const changed = 1\n')
    expect(digestOf(t, 'app/a.ts')).not.toBe(before)
  })

  test('rootDirs declines', () => {
    const t = tree({ 'a.ts': 'export {}\n' })
    const graph = createImportGraph({
      ctx: createKeyContext({ cwd: t.root, env: {} }),
      store: null,
      tsconfig: info({ rootDirs: ['a', 'b'] }, t),
    })
    expect(isDeclined(graph.digest(t.path('a.ts')))).toBe(true)
  })

  test('a second computation parses nothing, and a stored scan is not parsed again', () => {
    const t = tree({ 'a.ts': "import './b'\n", 'b.ts': "import './c'\n", 'c.ts': 'export {}\n' })
    const store = createImportStore(t.path('.cache'), IMPORT_SCANNER_VERSION)
    resetSpecifierMemo()
    const first = createImportGraph({
      ctx: createKeyContext({ cwd: t.root, env: {} }),
      store,
      tsconfig: null,
    })
    first.digest(t.path('a.ts'))
    expect(first.stats.parses).toBe(3)
    first.digest(t.path('b.ts'))
    expect(first.stats.parses).toBe(3)
    resetSpecifierMemo()
    const second = createImportGraph({
      ctx: createKeyContext({ cwd: t.root, env: {} }),
      store,
      tsconfig: null,
    })
    second.digest(t.path('a.ts'))
    expect(second.stats.parses).toBe(0)
  })
})

function info(
  compilerOptions: Record<string, unknown>,
  t: Tree,
  base: string | null = null,
): TsconfigInfo {
  return {
    path: t.path('tsconfig.json'),
    configDir: t.root,
    compilerOptions,
    pathsBase: base ?? t.root,
    baseUrl: compilerOptions.baseUrl === undefined ? null : t.root,
  }
}
