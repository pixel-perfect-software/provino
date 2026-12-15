// Test support for the key recipes: a temp tree with fake package manifests (so nothing real is
// loaded: a recipe reads only text) and a function that computes a key over a fresh context.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { JsonValue, TransformRequest } from '@provino/types'
import { stableJson } from '../../cache/fingerprint.ts'
import type { ImportStore } from '../../cache/import-store.ts'
import { createKeyContext, type Declined, isDeclined, type KeyContext } from './context.ts'
import { recipeKey, type TransformerRecipe } from './recipe.ts'
import { recognize } from './recognize.ts'

export interface Tree {
  readonly root: string
  put(relative: string, text: string): void
  remove(relative: string): void
  path(relative: string): string
  /** A symbolic link at `relative` to the path `target` (relative to the tree). */
  link(relative: string, target: string): void
  cleanup(): void
}

export function makeTree(files: Readonly<Record<string, string>> = {}): Tree {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-key-')))
  const tree: Tree = {
    root,
    put(relative, text) {
      const path = join(root, relative)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, text)
    },
    remove(relative) {
      rmSync(join(root, relative), { recursive: true, force: true })
    },
    path: (relative) => join(root, relative),
    link(relative, target) {
      const path = join(root, relative)
      mkdirSync(dirname(path), { recursive: true })
      symlinkSync(join(root, target), path)
    },
    cleanup() {
      rmSync(root, { recursive: true, force: true })
    },
  }
  for (const [relative, text] of Object.entries(files)) tree.put(relative, text)
  return tree
}

/** A manifest for each `name: version`, as the files of a fake install. */
export function fakePackages(versions: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(versions).map(([name, version]) => [
      `node_modules/${name}/package.json`,
      JSON.stringify({ name, version }),
    ]),
  )
}

/** The manifests of the packages Babel's targets lookup needs, for a tree that runs a Babel recipe. */
export const BABEL_SUPPORT: Readonly<Record<string, string>> = fakePackages({
  '@babel/helper-compilation-targets': '7.29.0',
  browserslist: '4.29.5',
  'caniuse-lite': '1.0.30001819',
})

/** The trees a test file made, so one `afterAll(trees.cleanup)` removes them. */
export function createTrees(): {
  make(files?: Readonly<Record<string, string>>): Tree
  readonly cleanup: () => void
} {
  const made: Tree[] = []
  return {
    make(files) {
      const tree = makeTree(files)
      made.push(tree)
      return tree
    },
    cleanup() {
      for (const tree of made) tree.cleanup()
    },
  }
}

/** Babel presets and plugins a fake install holds, by their short names. */
function fakeBabelItems(): Record<string, string> {
  const files: Record<string, string> = {}
  for (const [type, names] of [
    ['preset', ['a', 'b', 'c', 'x']],
    ['plugin', ['a', 'b', 'c', 'p', 'q', 'x', 'z']],
  ] as const) {
    for (const name of names) {
      const dir = `node_modules/babel-${type}-${name}`
      files[`${dir}/package.json`] = JSON.stringify({
        name: `babel-${type}-${name}`,
        version: '1.0.0',
      })
      files[`${dir}/index.js`] = 'module.exports = {}\n'
    }
  }
  return files
}

export const BABEL_ITEMS: Readonly<Record<string, string>> = fakeBabelItems()

export interface KeyCase {
  readonly recipe: TransformerRecipe
  readonly tree: Tree
  /** The transformer module, relative to the tree. */
  readonly module: string
  readonly options?: JsonValue
  readonly config?: Readonly<Record<string, JsonValue>>
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly filename: string
  readonly source: string
  readonly instrument?: boolean
  readonly nodeVersion?: string
  readonly store?: ImportStore | null
  readonly ctx?: KeyContext
}

/** The key of one file, over a fresh context (so a file edited since the last call is seen). */
// (`keyString`, `declines`, `around` and `changes` below are the forms a test reads.)
export function keyOf(spec: KeyCase): string | Declined {
  const ctx =
    spec.ctx ??
    createKeyContext({
      cwd: spec.tree.root,
      env: spec.env ?? {},
      nodeVersion: spec.nodeVersion ?? 'v26.0.0',
    })
  const modulePath = spec.tree.path(spec.module)
  const found = recognize(modulePath, ctx)
  if (found === null) throw new Error(`not recognised: ${modulePath}`)
  const config: Record<string, JsonValue> = {
    rootDir: spec.tree.root,
    cwd: spec.tree.root,
    ...spec.config,
  }
  const base = found.recipe.base(
    {
      rule: {
        pattern: '.',
        transformer: { module: modulePath, export: 'default' },
        options: spec.options ?? {},
      },
      config,
      configString: stableJson(config),
      modulePath,
      pkg: found.pkg,
      importStore: spec.store ?? null,
    },
    ctx,
  )
  if (isDeclined(base)) return base
  const request = {
    filename: spec.filename,
    source: spec.source,
    role: 'test',
    consumer: 'require',
    instrument: spec.instrument ?? false,
  } satisfies TransformRequest
  return recipeKey(spec.recipe, base, request, ctx)
}

/** The key of `spec`; a decline is an error. */
export function keyString(spec: KeyCase): string {
  const key = keyOf(spec)
  if (isDeclined(key)) throw new Error(`declined: ${key.declined}`)
  return key
}

/** Whether the recipe declines to key `spec`. */
export function declines(spec: KeyCase): boolean {
  return isDeclined(keyOf(spec))
}

/** The key before and after `change` (`after` overrides the case for the second key). */
export function around(
  spec: KeyCase,
  change: () => void,
  after: Partial<KeyCase> = {},
): [string, string] {
  const before = keyString(spec)
  change()
  return [before, keyString({ ...spec, ...after })]
}

/** Whether `change` changes the key. */
export function changes(spec: KeyCase, change: () => void, after: Partial<KeyCase> = {}): boolean {
  const [before, afterKey] = around(spec, change, after)
  return before !== afterKey
}
