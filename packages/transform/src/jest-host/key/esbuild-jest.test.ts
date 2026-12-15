import { afterAll, beforeEach, describe, expect, test } from 'provino'
import { esbuildJestRecipe } from './esbuild-jest.ts'
import {
  BABEL_ITEMS,
  BABEL_SUPPORT,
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
    ...BABEL_SUPPORT,
    ...BABEL_ITEMS,
    ...fakePackages({
      'babel-preset-jest': '26.6.2',
      'babel-plugin-istanbul': '6.0.0',
      '@babel/plugin-transform-modules-commonjs': '7.29.0',
      'esbuild-jest': '0.5.0',
      esbuild: '0.25.0',
      'babel-jest': '26.6.3',
      '@babel/core': '7.29.0',
    }),
    'src/a.ts': 'export const a = 1\n',
  })
  return {
    tree,
    spec: {
      recipe: esbuildJestRecipe,
      tree,
      module: 'node_modules/esbuild-jest/esbuild-jest.js',
      filename: tree.path('src/a.ts'),
      source: 'export const a = 1\n',
    },
  }
}

describe('esbuild-jest key', () => {
  let setup: ReturnType<typeof project>
  beforeEach(() => {
    setup = project()
  })

  test('content, options, config, esbuild and package versions are inputs', () => {
    const base = keyString(setup.spec)
    expect(keyString(setup.spec)).toBe(base)
    expect(keyString({ ...setup.spec, source: 'y' })).not.toBe(base)
    expect(keyString({ ...setup.spec, options: { target: 'es2020' } })).not.toBe(base)
    expect(keyString({ ...setup.spec, options: { loaders: { '.foo': 'js' } } })).not.toBe(base)
    expect(keyString({ ...setup.spec, config: { testTimeout: 1 } })).not.toBe(base)
    setup.tree.put(
      'node_modules/esbuild/package.json',
      JSON.stringify({ name: 'esbuild', version: '0.26.0' }),
    )
    expect(keyString(setup.spec)).not.toBe(base)
  })

  test("Babel's inputs apply only when the nested babel-jest runs", () => {
    const plain = keyString(setup.spec)
    setup.tree.put('babel.config.json', '{"plugins":["a"]}')
    expect(keyString(setup.spec)).toBe(plain)
    const mocking = { ...setup.spec, source: "jest.mock('x')\n" }
    const before = keyString(mocking)
    setup.tree.put('babel.config.json', '{"plugins":["b"]}')
    expect(keyString(mocking)).not.toBe(before)
    const instrumented = { ...setup.spec, instrument: true }
    const i1 = keyString(instrumented)
    setup.tree.put('babel.config.json', '{"plugins":["c"]}')
    expect(keyString(instrumented)).not.toBe(i1)
  })

  test("the nested babel-jest's own packages and the modules transform are inputs for a mocking file", () => {
    const mocking = { ...setup.spec, source: "jest.mock('x')\n" }
    for (const name of [
      'babel-preset-jest',
      'babel-plugin-istanbul',
      '@babel/plugin-transform-modules-commonjs',
      '@babel/core',
    ]) {
      const before = keyString(mocking)
      setup.tree.put(
        `node_modules/${name}/package.json`,
        JSON.stringify({ name, version: '99.9.9' }),
      )
      expect(keyString(mocking)).not.toBe(before)
      expect(keyString(setup.spec)).toBe(keyString(setup.spec))
    }
  })

  test('esbuild missing declines', () => {
    setup.tree.remove('node_modules/esbuild')
    expect(declines(setup.spec)).toBe(true)
  })
})
