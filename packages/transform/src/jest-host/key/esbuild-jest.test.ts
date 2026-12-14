import { afterAll, beforeEach, describe, expect, test } from 'provino'
import { isDeclined } from './context.ts'
import { esbuildJestRecipe } from './esbuild-jest.ts'
import {
  BABEL_ITEMS,
  BABEL_SUPPORT,
  type KeyCase,
  keyOf,
  makeTree,
  type Tree,
} from './test-support.ts'

const trees: Tree[] = []
afterAll(() => {
  for (const tree of trees) tree.cleanup()
})

function project(): { tree: Tree; spec: KeyCase } {
  const tree = makeTree({
    ...BABEL_SUPPORT,
    ...BABEL_ITEMS,
    'node_modules/babel-preset-jest/package.json': JSON.stringify({
      name: 'babel-preset-jest',
      version: '26.6.2',
    }),
    'node_modules/babel-plugin-istanbul/package.json': JSON.stringify({
      name: 'babel-plugin-istanbul',
      version: '6.0.0',
    }),
    'node_modules/@babel/plugin-transform-modules-commonjs/package.json': JSON.stringify({
      name: '@babel/plugin-transform-modules-commonjs',
      version: '7.29.0',
    }),
    'node_modules/esbuild-jest/package.json': JSON.stringify({
      name: 'esbuild-jest',
      version: '0.5.0',
    }),
    'node_modules/esbuild/package.json': JSON.stringify({ name: 'esbuild', version: '0.25.0' }),
    'node_modules/babel-jest/package.json': JSON.stringify({
      name: 'babel-jest',
      version: '26.6.3',
    }),
    'node_modules/@babel/core/package.json': JSON.stringify({
      name: '@babel/core',
      version: '7.29.0',
    }),
    'src/a.ts': 'export const a = 1\n',
  })
  trees.push(tree)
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

function keyString(spec: KeyCase): string {
  const key = keyOf(spec)
  if (isDeclined(key)) throw new Error(`declined: ${key.declined}`)
  return key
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
    expect(isDeclined(keyOf(setup.spec))).toBe(true)
  })
})
