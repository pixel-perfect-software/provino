// Inputs every recipe shares: where the transformer really is, its entry file, the environment read
// when a key is made, and the release lines a recipe was written for.
import { afterAll, describe, expect, test } from 'provino'
import { createKeyContext, isDeclined } from './context.ts'
import { swcJestRecipe } from './swc-jest.ts'
import { type KeyCase, keyOf, makeTree, type Tree } from './test-support.ts'
import { tsJestRecipe } from './ts-jest.ts'

const trees: Tree[] = []
afterAll(() => {
  for (const tree of trees) tree.cleanup()
})

function swcProject(extra: Record<string, string> = {}): { tree: Tree; spec: KeyCase } {
  const tree = makeTree({
    'node_modules/@swc/jest/package.json': JSON.stringify({ name: '@swc/jest', version: '0.2.39' }),
    'node_modules/@swc/jest/index.js': 'module.exports = 1\n',
    'node_modules/@swc/core/package.json': JSON.stringify({
      name: '@swc/core',
      version: '1.16.22',
    }),
    'src/a.ts': 'export const a = 1\n',
    ...extra,
  })
  trees.push(tree)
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

function keyString(spec: KeyCase): string {
  const key = keyOf(spec)
  if (isDeclined(key)) throw new Error(`declined: ${key.declined}`)
  return key
}

describe('the transformer itself', () => {
  test("its entry file's content is an input: a patch with the version unchanged misses", () => {
    const { tree, spec } = swcProject()
    const before = keyString(spec)
    tree.put('node_modules/@swc/jest/index.js', 'module.exports = 2\n')
    expect(keyString(spec)).not.toBe(before)
  })

  test('a linked install is recognised by its real path, and its dependencies come from there', () => {
    const tree = makeTree({
      'store/@swc/jest/package.json': JSON.stringify({ name: '@swc/jest', version: '0.2.39' }),
      'store/@swc/jest/index.js': 'module.exports = 1\n',
      'store/node_modules/@swc/core/package.json': JSON.stringify({
        name: '@swc/core',
        version: '1.16.22',
      }),
      'src/a.ts': 'export const a = 1\n',
    })
    trees.push(tree)
    tree.link('node_modules/@swc/jest', 'store/@swc/jest')
    const spec: KeyCase = {
      recipe: swcJestRecipe,
      tree,
      module: 'node_modules/@swc/jest/index.js',
      filename: tree.path('src/a.ts'),
      source: 'export const a = 1\n',
    }
    const before = keyString(spec)
    tree.put(
      'store/node_modules/@swc/core/package.json',
      JSON.stringify({ name: '@swc/core', version: '1.16.23' }),
    )
    expect(keyString(spec)).not.toBe(before)
  })

  test('a transformer that is two versions apart on the same path is not recognised', () => {
    const { tree, spec } = swcProject()
    tree.put(
      'node_modules/@swc/jest/package.json',
      JSON.stringify({ name: '@swc/jest', version: '0.2.40' }),
    )
    expect(() => keyOf(spec)).toThrow('not recognised')
    tree.put(
      'node_modules/@swc/jest/package.json',
      JSON.stringify({ name: '@swc/jest', version: '0.2.38' }),
    )
    expect(() => keyOf(spec)).toThrow('not recognised')
  })
})

describe('the parser', () => {
  test("the scans parse through the wrapper that keeps oxc off a test's fake timers", async () => {
    const { readFileSync } = await import('node:fs')
    for (const file of ['js-config-scan.ts', 'import-graph.ts']) {
      const text = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8')
      expect(text).not.toContain("from 'oxc-parser'")
      expect(text).toContain("internal/parse-sync.ts'")
    }
  })

  test('a key computed while the global timers are fakes never calls them', () => {
    const { tree, spec } = swcProject()
    tree.put('.swcrc', '{}')
    const calls: string[] = []
    const realSet = globalThis.setTimeout
    const realClear = globalThis.clearTimeout
    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
      calls.push('setTimeout')
      return realSet(...args)
    }) as typeof setTimeout
    globalThis.clearTimeout = ((...args: Parameters<typeof clearTimeout>) => {
      calls.push('clearTimeout')
      return realClear(...args)
    }) as typeof clearTimeout
    try {
      const jsConfig = makeTree({
        'node_modules/ts-jest/package.json': JSON.stringify({
          name: 'ts-jest',
          version: '29.4.15',
        }),
        'node_modules/typescript/package.json': JSON.stringify({
          name: 'typescript',
          version: '5.9.3',
        }),
        'tsconfig.json': '{}',
        'ast.js': "module.exports = { name: 'a', version: 1 }\n",
        'src/a.ts': "import './b'\n",
        'src/b.ts': 'export {}\n',
      })
      trees.push(jsConfig)
      keyOf({
        recipe: tsJestRecipe,
        tree: jsConfig,
        module: 'node_modules/ts-jest/dist/index.js',
        filename: jsConfig.path('src/a.ts'),
        source: "import './b'\n",
        options: { astTransformers: { before: ['<rootDir>/ast.js'] } },
      })
      keyOf(spec)
    } finally {
      globalThis.setTimeout = realSet
      globalThis.clearTimeout = realClear
    }
    expect(calls).toEqual([])
  })
})

describe('the environment', () => {
  test('the context reads process.env at each access, not a copy from when it was made', () => {
    const context = createKeyContext()
    const name = 'PROVINO_KEY_TEST_LATE'
    expect(context.env[name]).toBeUndefined()
    process.env[name] = 'late'
    try {
      expect(context.env[name]).toBe('late')
    } finally {
      delete process.env[name]
    }
  })

  test('a recipe variable set after the base was made changes the next key', () => {
    const { tree, spec } = swcProject()
    const live = { ...process.env }
    const context = createKeyContext({ cwd: tree.root, nodeVersion: 'v26.0.0' })
    const withContext = { ...spec, ctx: context }
    const before = keyString(withContext)
    process.env.SWC_ENV = 'production'
    try {
      expect(keyString(withContext)).not.toBe(before)
    } finally {
      if (live.SWC_ENV === undefined) delete process.env.SWC_ENV
      else process.env.SWC_ENV = live.SWC_ENV
    }
  })

  test('TS_JEST_HOOKS is read each time a key is made', () => {
    const tree = makeTree({
      'node_modules/ts-jest/package.json': JSON.stringify({ name: 'ts-jest', version: '29.4.15' }),
      'node_modules/typescript/package.json': JSON.stringify({
        name: 'typescript',
        version: '5.9.3',
      }),
      'hooks.js': 'module.exports = {}\n',
      'src/a.ts': 'export const a = 1\n',
    })
    trees.push(tree)
    const spec: KeyCase = {
      recipe: tsJestRecipe,
      tree,
      module: 'node_modules/ts-jest/dist/index.js',
      filename: tree.path('src/a.ts'),
      source: 'export const a = 1\n',
      options: { isolatedModules: true },
    }
    const context = createKeyContext({ cwd: tree.root, nodeVersion: 'v26.0.0' })
    const withContext = { ...spec, ctx: context }
    const before = keyString(withContext)
    process.env.TS_JEST_HOOKS = './hooks.js'
    try {
      expect(keyString(withContext)).not.toBe(before)
    } finally {
      delete process.env.TS_JEST_HOOKS
    }
  })
})
