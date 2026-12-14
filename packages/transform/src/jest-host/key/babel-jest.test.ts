// babel-jest's key (and the Babel discovery it shares with ts-jest's babelConfig and esbuild-jest):
// one test per input, over fake installs.
import { afterAll, beforeEach, describe, expect, test } from 'provino'
import { babelJestRecipe } from './babel-jest.ts'
import { isDeclined } from './context.ts'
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

function project(version = '30.5.2'): { tree: Tree; spec: KeyCase } {
  const tree = makeTree({
    ...BABEL_SUPPORT,
    ...BABEL_ITEMS,
    'node_modules/babel-jest/package.json': JSON.stringify({ name: 'babel-jest', version }),
    'node_modules/@babel/core/package.json': JSON.stringify({
      name: '@babel/core',
      version: '7.29.0',
    }),
    'node_modules/babel-preset-jest/package.json': JSON.stringify({
      name: 'babel-preset-jest',
      version,
    }),
    'node_modules/babel-plugin-istanbul/package.json': JSON.stringify({
      name: 'babel-plugin-istanbul',
      version: '7.0.0',
    }),
    'package.json': JSON.stringify({ name: 'app', version: '1.0.0' }),
    'babel.config.json': '{"presets":["a"]}',
    'src/a.js': 'export const a = 1\n',
  })
  trees.push(tree)
  return {
    tree,
    spec: {
      recipe: babelJestRecipe,
      tree,
      module: 'node_modules/babel-jest/build/index.js',
      filename: tree.path('src/a.js'),
      source: 'export const a = 1\n',
    },
  }
}

function keyString(spec: KeyCase): string {
  const key = keyOf(spec)
  if (isDeclined(key)) throw new Error(`declined: ${key.declined}`)
  return key
}

function changes(spec: KeyCase, change: () => void, after: Partial<KeyCase> = {}): boolean {
  const before = keyString(spec)
  change()
  return keyString({ ...spec, ...after }) !== before
}

describe('babel-jest key', () => {
  let setup: ReturnType<typeof project>
  beforeEach(() => {
    setup = project()
  })

  test('the same inputs give the same key', () => {
    expect(keyString(setup.spec)).toBe(keyString(setup.spec))
  })

  test('content, path, instrument, options and config are inputs', () => {
    const base = keyString(setup.spec)
    expect(keyString({ ...setup.spec, source: 'x' })).not.toBe(base)
    expect(keyString({ ...setup.spec, filename: setup.tree.path('src/b.js') })).not.toBe(base)
    expect(keyString({ ...setup.spec, instrument: true })).not.toBe(base)
    expect(keyString({ ...setup.spec, options: { excludeJestPreset: true } })).not.toBe(base)
    expect(keyString({ ...setup.spec, config: { testTimeout: 1 } })).not.toBe(base)
  })

  test('the package versions are inputs', () => {
    for (const name of [
      'babel-jest',
      '@babel/core',
      'babel-preset-jest',
      'babel-plugin-istanbul',
    ]) {
      expect(
        changes(setup.spec, () =>
          setup.tree.put(
            `node_modules/${name}/package.json`,
            JSON.stringify({ name, version: name === 'babel-jest' ? '30.5.1' : '9.9.9' }),
          ),
        ),
      ).toBe(true)
    }
  })

  test('NODE_ENV, BABEL_ENV and the Node version are inputs', () => {
    const base = keyString(setup.spec)
    expect(keyString({ ...setup.spec, env: { NODE_ENV: 'test' } })).not.toBe(base)
    expect(keyString({ ...setup.spec, env: { BABEL_ENV: 'test' } })).not.toBe(base)
    expect(keyString({ ...setup.spec, env: { BABEL_ENV: '' } })).not.toBe(base)
    expect(keyString({ ...setup.spec, nodeVersion: 'v24.0.0' })).not.toBe(base)
  })

  test('the root config, its extends chain and a configFile option are inputs', () => {
    expect(
      changes(setup.spec, () => setup.tree.put('babel.config.json', '{"presets":["b"]}')),
    ).toBe(true)
    setup.tree.put('babel.config.json', '{"extends":"./base.json"}')
    setup.tree.put('base.json', '{}')
    expect(changes(setup.spec, () => setup.tree.put('base.json', '{"plugins":["p"]}'))).toBe(true)
    setup.tree.put('other.json', '{}')
    const spec = { ...setup.spec, options: { configFile: './other.json' } }
    expect(changes(spec, () => setup.tree.put('other.json', '{"plugins":["q"]}'))).toBe(true)
    expect(changes(spec, () => setup.tree.put('babel.config.json', '{"plugins":["z"]}'))).toBe(
      false,
    )
    expect(keyString({ ...setup.spec, options: { configFile: false } })).not.toBe(
      keyString(setup.spec),
    )
  })

  test('a root config appearing, and a JS config read statically', () => {
    expect(
      changes(setup.spec, () => setup.tree.put('babel.config.cjs', 'module.exports = {}\n')),
    ).toBe(true)
    setup.tree.put('babel.config.cjs', 'module.exports = { presets: [process.env.PRESET] }\n')
    const withPreset = { ...setup.spec, env: { PRESET: 'a' } }
    expect(keyString(withPreset)).not.toBe(keyString({ ...setup.spec, env: { PRESET: 'b' } }))
    expect(keyString({ ...setup.spec, env: { PRESET: 'a', UNRELATED: 'x' } })).toBe(
      keyString(withPreset),
    )
  })

  test('a JS config that reads the environment dynamically declines', () => {
    setup.tree.put('babel.config.cjs', 'module.exports = (api) => ({ x: process.env[api.name] })\n')
    expect(isDeclined(keyOf(setup.spec))).toBe(true)
    setup.tree.put('babel.config.cjs', 'module.exports = { env: { ...process.env } }\n')
    expect(isDeclined(keyOf(setup.spec))).toBe(true)
    setup.tree.put('babel.config.cjs', 'module.exports = require(name)\n')
    expect(isDeclined(keyOf(setup.spec))).toBe(true)
  })

  test('a JS config is followed into the local files it requires and the paths it names', () => {
    setup.tree.put(
      'babel.config.cjs',
      "const p = require('./plugin')\nmodule.exports = { plugins: [p], extra: './data.txt' }\n",
    )
    setup.tree.put('plugin.js', 'module.exports = 1\n')
    setup.tree.put('data.txt', 'one')
    expect(changes(setup.spec, () => setup.tree.put('plugin.js', 'module.exports = 2\n'))).toBe(
      true,
    )
    expect(changes(setup.spec, () => setup.tree.put('data.txt', 'two'))).toBe(true)
    setup.tree.remove('plugin.js')
    expect(isDeclined(keyOf(setup.spec))).toBe(true)
  })

  test('.babelrc files, .babelignore and the babel key up to the package root are inputs', () => {
    setup.tree.put('src/package.json', JSON.stringify({ name: 'inner' }))
    expect(changes(setup.spec, () => setup.tree.put('src/.babelrc', '{}'))).toBe(true)
    expect(changes(setup.spec, () => setup.tree.put('src/.babelrc', '{"plugins":["x"]}'))).toBe(
      true,
    )
    expect(changes(setup.spec, () => setup.tree.put('src/.babelignore', 'a'))).toBe(true)
    expect(
      changes(setup.spec, () =>
        setup.tree.put(
          'src/package.json',
          JSON.stringify({ name: 'inner', babel: { presets: ['x'] } }),
        ),
      ),
    ).toBe(true)
    // Not an input: the rest of a package.json, or a .babelrc above the package root.
    expect(
      changes(setup.spec, () =>
        setup.tree.put(
          'src/package.json',
          JSON.stringify({ name: 'inner', babel: { presets: ['x'] }, version: '2' }),
        ),
      ),
    ).toBe(false)
    expect(changes(setup.spec, () => setup.tree.put('.babelrc', '{"plugins":["above"]}'))).toBe(
      false,
    )
  })

  test('babelrc: false skips the relative configs', () => {
    const spec = { ...setup.spec, options: { babelrc: false } }
    expect(changes(spec, () => setup.tree.put('src/.babelrc', '{}'))).toBe(false)
  })

  test('rootMode upward reads configs above the root', () => {
    setup.tree.put('pkg/package.json', '{"name":"pkg"}')
    const spec = {
      ...setup.spec,
      options: { rootMode: 'upward' },
      config: { rootDir: setup.tree.path('pkg') },
      filename: setup.tree.path('pkg/a.js'),
    }
    expect(changes(spec, () => setup.tree.put('babel.config.json', '{"presets":["c"]}'))).toBe(true)
  })

  test('browserslist: its files, the package.json key and its variables are inputs', () => {
    expect(
      changes(setup.spec, () => setup.tree.put('.browserslistrc', 'last 1 chrome version')),
    ).toBe(true)
    expect(
      changes(setup.spec, () => setup.tree.put('.browserslistrc', 'last 2 chrome version')),
    ).toBe(true)
    expect(
      changes(setup.spec, () =>
        setup.tree.put('package.json', JSON.stringify({ name: 'app', browserslist: ['ie 11'] })),
      ),
    ).toBe(true)
    const base = keyString(setup.spec)
    for (const name of [
      'BROWSERSLIST',
      'BROWSERSLIST_CONFIG',
      'BROWSERSLIST_ROOT_PATH',
      'BROWSERSLIST_ENV',
      'BROWSERSLIST_DANGEROUS_EXTEND',
      'BROWSERSLIST_STATS',
    ]) {
      expect(keyString({ ...setup.spec, env: { [name]: 'x' } })).not.toBe(base)
    }
    expect(keyString({ ...setup.spec, env: { BROWSERSLIST_DISABLE_CACHE: '1' } })).toBe(base)
    setup.tree.put('.browserslistrc', 'extends shared-config')
    expect(isDeclined(keyOf(setup.spec))).toBe(true)
  })

  test('29.7 is recognised and a package that is not installed declines', () => {
    const old = project('29.7.0')
    expect(typeof keyOf(old.spec)).toBe('string')
    setup.tree.remove('node_modules/babel-preset-jest')
    expect(isDeclined(keyOf(setup.spec))).toBe(true)
  })
})
