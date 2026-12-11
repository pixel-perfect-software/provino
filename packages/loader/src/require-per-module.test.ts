// A module's `require` is the registry's own: no Node `createRequire` per evaluation, and Node's
// cache, extensions and lookup paths as its values.
import Module, { createRequire } from 'node:module'
import { join } from 'node:path'
import type { FileRegistry } from '@provino/types'
import { beforeAll, expect, onTestFinished, test } from 'provino'
import { loaderOptionsFor, writeTree } from './internal/test-support.ts'
import { createLoader } from './loader.ts'

const MODULES = 20

let root = ''
beforeAll(() => {
  const files: Record<string, string> = {
    'a.test.cjs': '',
    'probe.cjs':
      "module.exports = { cache: require.cache, extensions: require.extensions, paths: require.resolve.paths, lookup: require.resolve.paths('some-package') }\n",
  }
  for (let i = 0; i < MODULES; i++) {
    files[`m${i}.cjs`] =
      i + 1 < MODULES ? `module.exports = require('./m${i + 1}.cjs') + 1\n` : 'module.exports = 0\n'
  }
  root = writeTree(files)
})

function registryFor(requireResolvePaths: 'node' | 'importer-relative'): FileRegistry {
  const loader = createLoader(loaderOptionsFor(root, { policy: { requireResolvePaths } }))
  return loader.createFileRegistry(join(root, 'a.test.cjs'), { tier: 'registry' })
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

interface Probe {
  cache: unknown
  extensions: unknown
  paths: (request: string) => string[] | null
  lookup: string[] | null
}

for (const policy of ['node', 'importer-relative'] as const) {
  test(`evaluating CommonJS modules makes no Node require per module (requireResolvePaths '${policy}')`, () => {
    const registry = registryFor(policy)
    const counted = countNodeRequires()
    expect(registry.require(join(root, 'm0.cjs'))).toBe(MODULES - 1)
    expect(counted()).toBe(0)
  })
}

test("a module's require.cache and require.extensions are Node's, and resolve.paths is Node's answer from its path", () => {
  const probe = registryFor('node').require(join(root, 'probe.cjs')) as Probe
  const node = createRequire(join(root, 'probe.cjs'))
  expect(probe.cache).toBe(node.cache)
  expect(probe.extensions).toBe(node.extensions)
  expect(probe.lookup).toEqual(node.resolve.paths('some-package'))
  expect(probe.paths('fs')).toEqual(node.resolve.paths('fs'))
  expect(probe.paths.name).toBe(node.resolve.paths.name)
  expect(probe.paths.length).toBe(node.resolve.paths.length)
})

test('a module loaded after user code reassigns Module._cache and _extensions gets the new objects', () => {
  const internals = Module as unknown as { _cache: object; _extensions: object }
  const cache = internals._cache
  const extensions = internals._extensions
  try {
    internals._cache = Object.create(null)
    internals._extensions = Object.assign(Object.create(null), extensions)
    const probe = registryFor('node').require(join(root, 'probe.cjs')) as Probe
    expect(probe.cache).toBe(internals._cache)
    expect(probe.extensions).toBe(internals._extensions)
  } finally {
    internals._cache = cache
    internals._extensions = extensions
  }
})
