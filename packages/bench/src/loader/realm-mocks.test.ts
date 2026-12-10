// The loader's mock contract under the `realm` tier (T2.8, D283): a factory mock, an automock, the
// actual paths and automock's scratch layer all work when the file's modules run in its own vm
// context, and the real modules they load (a `node_modules` package included) are evaluated there.
// What the mock values themselves are made of (the mock engine's arrays and functions, made in the
// worker) is the worker's business, not the loader's.
import { join } from 'node:path'
import { type Context, createContext, runInContext } from 'node:vm'
import type { FileRegistry } from '@provino/types'
import { expect, onTestFinished, test } from 'provino'
import { at, fileWithMocks, loaderFor, writeTree } from './test-support.ts'

const FILES = {
  'counted.ts': [
    'const g = globalThis as { __loads?: number }',
    'g.__loads = (g.__loads ?? 0) + 1',
    'export const list: number[] = [1]',
    'export function hello(): string { return "real" }',
    '',
  ].join('\n'),
  'node_modules/pkg/package.json': '{ "name": "pkg", "main": "index.js" }\n',
  'node_modules/pkg/index.js':
    'globalThis.__pkgLoads = (globalThis.__pkgLoads ?? 0) + 1\n' +
    'exports.list = []\nexports.name = function name() { return "pkg" }\n',
  'uses.cjs': "module.exports = { pkg: require('pkg'), counted: require('./counted.ts') }\n",
  'entry.test.ts': '',
}

interface Realm {
  readonly context: Context
  readonly global: Record<string, unknown>
  readonly Array: unknown
}

function realmFile(): { root: string; files: FileRegistry; realm: Realm } {
  const root = writeTree(FILES)
  const context = createContext()
  const realm: Realm = {
    context,
    global: runInContext('globalThis', context) as Record<string, unknown>,
    Array: runInContext('Array', context),
  }
  const { files } = fileWithMocks(loaderFor(root), join(root, 'entry.test.ts'), {
    tier: 'realm',
    context: () => context,
  })
  onTestFinished(() => {
    files.dispose()
  })
  return { root, files, realm }
}

test('a factory mock stands in for a user module and a package; the actual paths load them in the context', () => {
  const { root, files, realm } = realmFile()
  files.registerMock('./counted.ts', null, {
    kind: 'factory',
    factory: () => ({ hello: () => 'mocked' }),
  })
  files.registerMock('pkg', null, {
    kind: 'factory',
    factory: () => ({ name: () => 'mocked pkg' }),
  })
  type Uses = { pkg: { name: () => string }; counted: { hello: () => string } }
  const uses = files.require<Uses>(join(root, 'uses.cjs'))
  expect(uses.counted.hello()).toBe('mocked')
  expect(uses.pkg.name()).toBe('mocked pkg')
  expect(realm.global.__loads).toBeUndefined()
  expect(realm.global.__pkgLoads).toBeUndefined()

  const actual = files.requireActual<{ list: unknown[] }>('./counted.ts', at(root, 'uses.cjs'))
  expect(actual.list.constructor).toBe(realm.Array)
  expect(realm.global.__loads).toBe(1)
  const actualPkg = files.requireActual<{ list: unknown[] }>('pkg', at(root, 'uses.cjs'))
  expect(actualPkg.list.constructor).toBe(realm.Array)
  expect(realm.global.__pkgLoads).toBe(1)
})

test('automock loads the real module in a scratch layer of the context; a later actual load evaluates it again', () => {
  const { root, files, realm } = realmFile()
  files.registerMock('./counted.ts', null, { kind: 'automock', spy: false })
  const mocked = files.require<{ hello: () => unknown }>('./counted.ts', at(root, 'a.ts'))
  expect(mocked.hello()).toBeUndefined()
  expect(realm.global.__loads).toBe(1)
  const actual = files.requireActual<{ hello: () => string; list: unknown[] }>('./counted.ts')
  expect(actual.hello()).toBe('real')
  expect(actual.list.constructor).toBe(realm.Array)
  expect(realm.global.__loads).toBe(2)
  files.requireActual('./counted.ts')
  expect(realm.global.__loads).toBe(2)
})

test('an automocked package is generated from its real load in the context, and the worker never loads it', () => {
  const { root, files, realm } = realmFile()
  const before: unknown = Reflect.get(globalThis, '__pkgLoads')
  files.registerMock('pkg', null, { kind: 'automock', spy: false })
  const mocked = files.require<{ name: () => unknown }>('pkg', at(root, 'uses.cjs'))
  expect(mocked.name()).toBeUndefined()
  expect(realm.global.__pkgLoads).toBe(1)
  expect(Reflect.get(globalThis, '__pkgLoads')).toBe(before)
})

test('resetModules and isolateModules reach the mocks and keep evaluating in the context', () => {
  const { root, files, realm } = realmFile()
  files.registerMock('./counted.ts', null, {
    kind: 'factory',
    factory: () => ({ hello: () => 'mocked' }),
  })
  type Uses = { pkg: { list: unknown[] }; counted: { hello: () => string } }
  const first = files.require<Uses>(join(root, 'uses.cjs'))
  expect(first.counted.hello()).toBe('mocked')
  const isolated = files.isolateModules(() => files.require<Uses>(join(root, 'uses.cjs')))
  expect(isolated).not.toBe(first)
  expect(isolated.pkg.list.constructor).toBe(realm.Array)
  expect(isolated.counted.hello()).toBe('mocked')
  files.resetModules()
  files.unregisterMock('./counted.ts', null)
  const after = files.require<Uses>(join(root, 'uses.cjs'))
  expect(after.counted.hello()).toBe('real')
  expect(after.pkg.list.constructor).toBe(realm.Array)
  // The file's first load, the isolated layer's and the one after the reset.
  expect(realm.global.__pkgLoads).toBe(3)
})
