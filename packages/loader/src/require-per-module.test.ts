// A module's `require` is the registry's own (jest-runtime builds one per module too). Node's
// `createRequire` of the module's path, which makes a `Module` and its lookup paths, is made only
// when `require.resolve.paths` asks Node's own answer, never per evaluation: a file at the `realm`
// tier evaluates every package it reaches, hundreds of modules a file. `require.cache` and
// `require.extensions` are Node's one cache and extension table, as on every `require` Node makes.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import Module, { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { FileRegistry } from '@provino/types'
import { afterAll, expect, onTestFinished, test } from 'provino'
import { loaderOptionsFor } from './internal/test-support.ts'
import { createLoader } from './loader.ts'

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

const MODULES = 20

function setup(requireResolvePaths: 'node' | 'importer-relative'): {
  root: string
  registry: FileRegistry
} {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-require-per-module-')))
  roots.push(root)
  const files: Record<string, string> = {
    'a.test.cjs': '',
    'probe.cjs':
      "module.exports = { cache: require.cache, extensions: require.extensions, paths: require.resolve.paths, lookup: require.resolve.paths('some-package') }\n",
  }
  for (let i = 0; i < MODULES; i++) {
    files[`m${i}.cjs`] =
      i + 1 < MODULES ? `module.exports = require('./m${i + 1}.cjs') + 1\n` : 'module.exports = 0\n'
  }
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  const loader = createLoader(loaderOptionsFor(root, { policy: { requireResolvePaths } }))
  return {
    root,
    registry: loader.createFileRegistry(join(root, 'a.test.cjs'), { tier: 'registry' }),
  }
}

/** Counts Node's lookup-path computations, which each `createRequire` makes once, from here on. */
function countNodeRequires(): () => number {
  const nodeModule = Module as unknown as { _nodeModulePaths: (from: string) => string[] }
  const original = nodeModule._nodeModulePaths
  let count = 0
  nodeModule._nodeModulePaths = (from) => {
    count += 1
    return original(from)
  }
  onTestFinished(() => {
    nodeModule._nodeModulePaths = original
  })
  return () => count
}

for (const policy of ['node', 'importer-relative'] as const) {
  test(`evaluating CommonJS modules makes no Node require per module (requireResolvePaths '${policy}')`, () => {
    const { root, registry } = setup(policy)
    const counted = countNodeRequires()
    expect(registry.require(join(root, 'm0.cjs'))).toBe(MODULES - 1)
    expect(counted()).toBe(0)
  })
}

test("a module's require.cache and require.extensions are Node's, and resolve.paths is Node's answer from its path", () => {
  const { root, registry } = setup('node')
  const probe = registry.require(join(root, 'probe.cjs')) as {
    cache: unknown
    extensions: unknown
    paths: (request: string) => string[] | null
    lookup: string[] | null
  }
  const node = createRequire(join(root, 'probe.cjs'))
  expect(probe.cache).toBe(node.cache)
  expect(probe.extensions).toBe(node.extensions)
  expect(probe.lookup).toEqual(node.resolve.paths('some-package'))
  expect(probe.paths('fs')).toEqual(node.resolve.paths('fs'))
  expect(probe.paths.name).toBe(node.resolve.paths.name)
  expect(probe.paths.length).toBe(node.resolve.paths.length)
})
