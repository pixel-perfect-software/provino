import { afterAll, beforeEach, describe, expect, test } from 'provino'
import { swcJestRecipe } from './swc-jest.ts'
import {
  createTrees,
  declines,
  fakePackages,
  type KeyCase,
  keyString,
  type Tree,
} from './test-support.ts'

const trees = createTrees()
afterAll(trees.cleanup)

function project(): { tree: Tree; spec: KeyCase } {
  const tree = trees.make({
    ...fakePackages({ '@swc/jest': '0.2.39', '@swc/core': '1.16.22' }),
    'src/a.ts': 'export const a = 1\n',
  })
  return {
    tree,
    spec: {
      recipe: swcJestRecipe,
      tree,
      module: 'node_modules/@swc/jest/index.js',
      filename: tree.path('src/a.ts'),
      source: 'export const a = 1\n',
    },
  }
}

describe('@swc/jest key', () => {
  let setup: ReturnType<typeof project>
  beforeEach(() => {
    setup = project()
  })

  test('the same inputs give the same key; content, path, instrument, options, config differ', () => {
    const base = keyString(setup.spec)
    expect(keyString(setup.spec)).toBe(base)
    expect(keyString({ ...setup.spec, source: 'y' })).not.toBe(base)
    expect(keyString({ ...setup.spec, filename: setup.tree.path('src/b.ts') })).not.toBe(base)
    expect(keyString({ ...setup.spec, instrument: true })).not.toBe(base)
    expect(keyString({ ...setup.spec, options: { jsc: { target: 'es2020' } } })).not.toBe(base)
    expect(keyString({ ...setup.spec, config: { testTimeout: 3 } })).not.toBe(base)
  })

  test('the package versions, the Node version and the environment are inputs', () => {
    const base = keyString(setup.spec)
    expect(keyString({ ...setup.spec, nodeVersion: 'v22.15.0' })).not.toBe(base)
    for (const name of ['NODE_ENV', 'BABEL_ENV', 'SWC_ENV']) {
      expect(keyString({ ...setup.spec, env: { [name]: 'x' } })).not.toBe(base)
    }
    setup.tree.put(
      'node_modules/@swc/core/package.json',
      JSON.stringify({ name: '@swc/core', version: '1.16.23' }),
    )
    expect(keyString(setup.spec)).not.toBe(base)
  })

  test('.swcrc at the working directory, above the file, and a configFile option are inputs', () => {
    const base = keyString(setup.spec)
    setup.tree.put('.swcrc', '{}')
    const withRc = keyString(setup.spec)
    expect(withRc).not.toBe(base)
    setup.tree.put('.swcrc', '{"jsc":{"target":"es5"}}')
    expect(keyString(setup.spec)).not.toBe(withRc)
    setup.tree.put('src/.swcrc', '{}')
    expect(keyString(setup.spec)).not.toBe(withRc)
    setup.tree.put('custom.json', '{}')
    const custom = { ...setup.spec, options: { configFile: 'custom.json' } }
    const before = keyString(custom)
    setup.tree.put('custom.json', '{"a":1}')
    expect(keyString(custom)).not.toBe(before)
  })

  test('swc plugins decline, and @swc/core missing declines', () => {
    expect(
      declines({ ...setup.spec, options: { jsc: { experimental: { plugins: [['p', {}]] } } } }),
    ).toBe(true)
    setup.tree.remove('node_modules/@swc/core')
    expect(declines(setup.spec)).toBe(true)
  })
})
