// ts-jest's key: one test per input, over fake installs whose packages hold only a manifest, so the
// keys here are computed with nothing loaded. The real transformer loading nothing on a warm hit is
// `../warm-load.test.ts`.
import { afterAll, beforeEach, describe, expect, test } from 'provino'
import { isDeclined } from './context.ts'
import { BABEL_SUPPORT, type KeyCase, keyOf, makeTree, type Tree } from './test-support.ts'
import { tsJestRecipe } from './ts-jest.ts'

const trees: Tree[] = []
afterAll(() => {
  for (const tree of trees) tree.cleanup()
})

function project(extra: Record<string, string> = {}): { tree: Tree; spec: KeyCase } {
  const tree = makeTree({
    'node_modules/ts-jest/package.json': JSON.stringify({ name: 'ts-jest', version: '29.4.15' }),
    'node_modules/ts-jest/.ts-jest-digest': 'digest-1',
    'node_modules/typescript/package.json': JSON.stringify({
      name: 'typescript',
      version: '5.9.3',
    }),
    'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true } }),
    'src/a.ts': "import { b } from './b'\nexport const a = b\n",
    'src/b.ts': 'export const b = 1\n',
    ...extra,
  })
  trees.push(tree)
  return {
    tree,
    spec: {
      recipe: tsJestRecipe,
      tree,
      module: 'node_modules/ts-jest/dist/index.js',
      filename: tree.path('src/a.ts'),
      source: "import { b } from './b'\nexport const a = b\n",
    },
  }
}

function keyString(spec: KeyCase): string {
  const key = keyOf(spec)
  if (isDeclined(key)) throw new Error(`declined: ${key.declined}`)
  return key
}

/** The key before and after `change`. */
function around(spec: KeyCase, change: () => void, after: Partial<KeyCase> = {}): [string, string] {
  const before = keyString(spec)
  change()
  return [before, keyString({ ...spec, ...after })]
}

describe('ts-jest key', () => {
  let setup: ReturnType<typeof project>
  beforeEach(() => {
    setup = project()
  })

  test('the same inputs give the same key, and nothing is loaded', () => {
    expect(keyString(setup.spec)).toBe(keyString(setup.spec))
    expect(keyString(setup.spec).startsWith('provino-key-v1:')).toBe(true)
  })

  test('the file content, path and instrument flag are inputs', () => {
    const base = keyString(setup.spec)
    expect(keyString({ ...setup.spec, source: `${setup.spec.source}//\n` })).not.toBe(base)
    expect(keyString({ ...setup.spec, filename: setup.tree.path('src/b.ts') })).not.toBe(base)
    expect(keyString({ ...setup.spec, instrument: true })).not.toBe(base)
  })

  test('the ts-jest version and its digest file are inputs', () => {
    const [before, after] = around(setup.spec, () =>
      setup.tree.put('node_modules/ts-jest/.ts-jest-digest', 'digest-2'),
    )
    expect(after).not.toBe(before)
    const [v1, v2] = around(setup.spec, () =>
      setup.tree.put(
        'node_modules/ts-jest/package.json',
        JSON.stringify({ name: 'ts-jest', version: '29.4.14' }),
      ),
    )
    expect(v2).not.toBe(v1)
  })

  test("the compiler's version and the compiler option are inputs", () => {
    const [before, after] = around(setup.spec, () =>
      setup.tree.put(
        'node_modules/typescript/package.json',
        JSON.stringify({ name: 'typescript', version: '5.9.4' }),
      ),
    )
    expect(after).not.toBe(before)
    setup.tree.put(
      'node_modules/ts-patch/package.json',
      JSON.stringify({ name: 'ts-patch', version: '3.0.0' }),
    )
    expect(keyString({ ...setup.spec, options: { compiler: 'ts-patch/compiler' } })).not.toBe(
      keyString(setup.spec),
    )
  })

  test('the transformer options, diagnostics and the Jest config are inputs', () => {
    const base = keyString(setup.spec)
    expect(keyString({ ...setup.spec, options: { diagnostics: false } })).not.toBe(base)
    expect(keyString({ ...setup.spec, options: { useESM: true } })).not.toBe(base)
    expect(
      keyString({ ...setup.spec, options: { stringifyContentPathRegex: '\\.html$' } }),
    ).not.toBe(base)
    expect(keyString({ ...setup.spec, config: { testTimeout: 5 } })).not.toBe(base)
    // `globals['ts-jest']` is merged under the options.
    expect(
      keyString({ ...setup.spec, config: { globals: { 'ts-jest': { isolatedModules: true } } } }),
    ).not.toBe(base)
  })

  test('cacheDirectory is not an input', () => {
    const a = keyString({ ...setup.spec, config: { cacheDirectory: '/a' } })
    const b = keyString({ ...setup.spec, config: { cacheDirectory: '/b' } })
    expect(a).toBe(b)
  })

  test('the tsconfig and the configs it extends are inputs', () => {
    const [before, after] = around(setup.spec, () =>
      setup.tree.put('tsconfig.json', JSON.stringify({ compilerOptions: { strict: false } })),
    )
    expect(after).not.toBe(before)
    setup.tree.put('base.json', JSON.stringify({ compilerOptions: { target: 'es2020' } }))
    setup.tree.put('tsconfig.json', JSON.stringify({ extends: './base.json' }))
    const [b1, b2] = around(setup.spec, () =>
      setup.tree.put('base.json', JSON.stringify({ compilerOptions: { target: 'es2022' } })),
    )
    expect(b2).not.toBe(b1)
  })

  test('the tsconfig option names a file, and an inline object counts', () => {
    setup.tree.put('config/ts.json', JSON.stringify({ compilerOptions: { target: 'es2019' } }))
    const spec = { ...setup.spec, options: { tsconfig: '<rootDir>/config/ts.json' } }
    const [before, after] = around(spec, () =>
      setup.tree.put('config/ts.json', JSON.stringify({ compilerOptions: { target: 'es2021' } })),
    )
    expect(after).not.toBe(before)
    expect(keyString({ ...setup.spec, options: { tsconfig: { target: 'es2015' } } })).not.toBe(
      keyString({ ...setup.spec, options: { tsconfig: { target: 'es2016' } } }),
    )
    expect(keyString({ ...setup.spec, options: { tsconfig: false } })).not.toBe(
      keyString(setup.spec),
    )
  })

  test('a tsconfig that appears nearer than the one used changes the key', () => {
    const nested = {
      ...setup.spec,
      config: { rootDir: setup.tree.path('pkg'), cwd: setup.tree.root },
    }
    setup.tree.put('pkg/placeholder.txt', '')
    const [before, after] = around(nested, () => setup.tree.put('pkg/tsconfig.json', '{}'))
    expect(after).not.toBe(before)
  })

  test('isolatedModules (the option, or the tsconfig after extends) drops the import closure', () => {
    setup.tree.put('src/b.ts', 'export const b = 1\n')
    const isolated = { ...setup.spec, options: { isolatedModules: true } }
    const [before, after] = around(isolated, () =>
      setup.tree.put('src/b.ts', 'export const b = 2\n'),
    )
    expect(after).toBe(before)
    setup.tree.put('base.json', JSON.stringify({ compilerOptions: { isolatedModules: true } }))
    setup.tree.put('tsconfig.json', JSON.stringify({ extends: './base.json' }))
    const [c1, c2] = around(setup.spec, () => setup.tree.put('src/b.ts', 'export const b = 3\n'))
    expect(c2).toBe(c1)
  })

  test('without isolatedModules an edit to an imported file changes the key', () => {
    const [before, after] = around(setup.spec, () =>
      setup.tree.put('src/b.ts', 'export const b = 2\n'),
    )
    expect(after).not.toBe(before)
  })

  test('babelConfig brings in Babel discovery: the config file and its content', () => {
    setup.tree.put(
      'node_modules/babel-jest/package.json',
      JSON.stringify({ name: 'babel-jest', version: '30.5.2' }),
    )
    setup.tree.put(
      'node_modules/@babel/core/package.json',
      JSON.stringify({ name: '@babel/core', version: '7.29.0' }),
    )
    for (const [path, text] of Object.entries(BABEL_SUPPORT)) setup.tree.put(path, text)
    setup.tree.put('babel.config.json', '{"presets":[]}')
    const spec = { ...setup.spec, options: { babelConfig: true } }
    expect(keyString(spec)).not.toBe(keyString(setup.spec))
    const [before, after] = around(spec, () =>
      setup.tree.put('babel.config.json', '{"sourceType":"script"}'),
    )
    expect(after).not.toBe(before)
    const [e1, e2] = around(spec, () => setup.tree.put('.babelrc', '{}'))
    expect(e2).not.toBe(e1)
  })

  test('babelConfig without babel-jest installed declines', () => {
    expect(isDeclined(keyOf({ ...setup.spec, options: { babelConfig: true } }))).toBe(true)
  })

  test('an AST transformer file and its local imports are inputs; a missing one declines', () => {
    setup.tree.put('ast/helper.js', 'module.exports = 1\n')
    setup.tree.put(
      'ast/t.js',
      "const h = require('./helper')\nmodule.exports = { name: 't', version: 1 }\n",
    )
    const spec = {
      ...setup.spec,
      options: { astTransformers: { before: ['<rootDir>/ast/t.js'] } },
    }
    const [before, after] = around(spec, () =>
      setup.tree.put(
        'ast/t.js',
        "const h = require('./helper')\nmodule.exports = { name: 't', version: 2 }\n",
      ),
    )
    expect(after).not.toBe(before)
    const [h1, h2] = around(spec, () => setup.tree.put('ast/helper.js', 'module.exports = 2\n'))
    expect(h2).not.toBe(h1)
    setup.tree.remove('ast/t.js')
    expect(isDeclined(keyOf(spec))).toBe(true)
  })

  test('TS_JEST_HOOKS and the file it names are inputs; logging variables are not', () => {
    const base = keyString(setup.spec)
    setup.tree.put('hooks.js', 'module.exports = {}\n')
    const hooked = { ...setup.spec, env: { TS_JEST_HOOKS: setup.tree.path('hooks.js') } }
    expect(keyString(hooked)).not.toBe(base)
    const [before, after] = around(hooked, () =>
      setup.tree.put('hooks.js', 'module.exports = { a: 1 }\n'),
    )
    expect(after).not.toBe(before)
    expect(keyString({ ...setup.spec, env: { TS_JEST_LOG: 'x', TS_JEST_DEBUG: '1' } })).toBe(base)
  })

  test('a tsconfig that does not parse, or sets rootDirs, declines', () => {
    setup.tree.put('tsconfig.json', '{ not json')
    expect(isDeclined(keyOf(setup.spec))).toBe(true)
    setup.tree.put('tsconfig.json', JSON.stringify({ compilerOptions: { rootDirs: ['a', 'b'] } }))
    expect(isDeclined(keyOf(setup.spec))).toBe(true)
  })

  test('a compiler that is not installed declines', () => {
    setup.tree.remove('node_modules/typescript')
    expect(isDeclined(keyOf(setup.spec))).toBe(true)
  })
})
