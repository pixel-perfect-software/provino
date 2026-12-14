// Test support for the key recipes: a temp tree with fake package manifests (so nothing real is
// loaded: a recipe reads only text) and a function that computes a key over a fresh context.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { JsonValue, TransformRequest } from '@provino/types'
import { stableJson } from '../../cache/fingerprint.ts'
import { createImportStore, type ImportStore } from '../../cache/import-store.ts'
import { createKeyContext, type Declined, isDeclined, type KeyContext } from './context.ts'
import { recipeKey, type TransformerRecipe } from './recipe.ts'
import { recognize } from './recognize.ts'

export interface Tree {
  readonly root: string
  put(relative: string, text: string): void
  remove(relative: string): void
  path(relative: string): string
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
    cleanup() {
      rmSync(root, { recursive: true, force: true })
    },
  }
  for (const [relative, text] of Object.entries(files)) tree.put(relative, text)
  return tree
}

/** A fake installed package: only its manifest exists. */
export function installPackage(
  tree: Tree,
  name: string,
  version: string,
  main = 'index.js',
): string {
  tree.put(`node_modules/${name}/package.json`, JSON.stringify({ name, version, main }))
  return tree.path(`node_modules/${name}/${main}`)
}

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
  return recipeKey(spec.recipe, base, {
    filename: spec.filename,
    source: spec.source,
    role: 'test',
    consumer: 'require',
    instrument: spec.instrument ?? false,
  } satisfies TransformRequest)
}

export function createStoreIn(tree: Tree): ImportStore {
  return createImportStore(tree.path('.cache'))
}
