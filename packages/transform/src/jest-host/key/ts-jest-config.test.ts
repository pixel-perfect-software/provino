// ts-jest's key, the inputs a review found missing: where `tsconfig` comes from when it is `false` or
// an object, which directory a relative path is read from, what the import closure declines on.
import { afterAll, beforeEach, describe, expect, test } from 'provino'
import { isDeclined } from './context.ts'
import {
  BABEL_ITEMS,
  BABEL_SUPPORT,
  type KeyCase,
  keyOf,
  makeTree,
  type Tree,
} from './test-support.ts'
import { tsJestRecipe } from './ts-jest.ts'

const trees: Tree[] = []
afterAll(() => {
  for (const tree of trees) tree.cleanup()
})

const SOURCE = "import { b } from './b'\nexport const a = b\n"

function project(extra: Record<string, string> = {}): { tree: Tree; spec: KeyCase } {
  const tree = makeTree({
    'node_modules/ts-jest/package.json': JSON.stringify({ name: 'ts-jest', version: '29.4.15' }),
    'node_modules/typescript/package.json': JSON.stringify({
      name: 'typescript',
      version: '5.9.3',
    }),
    'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true } }),
    'src/a.ts': SOURCE,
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
      source: SOURCE,
    },
  }
}

function keyString(spec: KeyCase): string {
  const key = keyOf(spec)
  if (isDeclined(key)) throw new Error(`declined: ${key.declined}`)
  return key
}

function declinedWith(spec: KeyCase): string | null {
  const key = keyOf(spec)
  return isDeclined(key) ? key.declined : null
}

function changes(spec: KeyCase, change: () => void): boolean {
  const before = keyString(spec)
  change()
  return keyString(spec) !== before
}

describe('ts-jest key: tsconfig discovery', () => {
  let setup: ReturnType<typeof project>
  beforeEach(() => {
    setup = project()
  })

  test('tsconfig: false still reads the tsconfig.json found from rootDir', () => {
    const spec = { ...setup.spec, options: { tsconfig: false } }
    expect(
      changes(spec, () => setup.tree.put('tsconfig.json', '{"compilerOptions":{"strict":false}}')),
    ).toBe(true)
  })

  test('an inline tsconfig object is merged over the tsconfig.json found from rootDir', () => {
    const spec = { ...setup.spec, options: { tsconfig: { module: 'commonjs' } } }
    expect(
      changes(spec, () => setup.tree.put('tsconfig.json', '{"compilerOptions":{"strict":false}}')),
    ).toBe(true)
  })

  test('isolatedModules comes from the merged result: the closure is off when the config sets it', () => {
    setup.tree.put('tsconfig.json', '{"compilerOptions":{"isolatedModules":true}}')
    for (const tsconfig of [false, { module: 'commonjs' }]) {
      const spec = { ...setup.spec, options: { tsconfig } }
      expect(
        changes(spec, () => setup.tree.put('src/b.ts', `export const b = ${Math.random()}\n`)),
      ).toBe(false)
    }
  })

  test('an inline object can turn isolatedModules off over the config', () => {
    setup.tree.put('tsconfig.json', '{"compilerOptions":{"isolatedModules":true}}')
    const spec = { ...setup.spec, options: { tsconfig: { isolatedModules: false } } }
    expect(changes(spec, () => setup.tree.put('src/b.ts', 'export const b = 2\n'))).toBe(true)
  })

  test('inline paths and baseUrl map specifiers, relative to the config found', () => {
    setup.tree.put('src/a.ts', "import '@lib/c'\n")
    const spec = {
      ...setup.spec,
      source: "import '@lib/c'\n",
      options: { tsconfig: { baseUrl: '.', paths: { '@lib/*': ['lib/*'] } } },
    }
    setup.tree.put('lib/c.ts', 'export const c = 1\n')
    expect(changes(spec, () => setup.tree.put('lib/c.ts', 'export const c = 2\n'))).toBe(true)
  })
})

describe('ts-jest key: paths are read from Jest cwd, <rootDir> from rootDir', () => {
  function apart(extra: Record<string, string> = {}): {
    tree: Tree
    spec: KeyCase
  } {
    const made = project({
      ...BABEL_SUPPORT,
      ...BABEL_ITEMS,
      'node_modules/babel-jest/package.json': JSON.stringify({
        name: 'babel-jest',
        version: '30.5.2',
      }),
      'node_modules/@babel/core/package.json': JSON.stringify({
        name: '@babel/core',
        version: '7.29.0',
      }),
      'proj/app/package.json': '{"name":"app"}',
      'proj/app/src/a.ts': SOURCE,
      'proj/app/src/b.ts': 'export const b = 1\n',
      'proj/tsconfig.app.json': '{"compilerOptions":{"strict":true}}',
      ...extra,
    })
    return {
      tree: made.tree,
      spec: {
        ...made.spec,
        filename: made.tree.path('proj/app/src/a.ts'),
        config: { cwd: made.tree.path('proj'), rootDir: made.tree.path('proj/app') },
      },
    }
  }

  test('a relative tsconfig path starts at cwd', () => {
    const { tree, spec } = apart()
    const withPath = { ...spec, options: { tsconfig: 'tsconfig.app.json' } }
    expect(
      changes(withPath, () =>
        tree.put('proj/tsconfig.app.json', '{"compilerOptions":{"strict":false}}'),
      ),
    ).toBe(true)
  })

  test('<rootDir> in a tsconfig path starts at rootDir', () => {
    const { tree, spec } = apart({ 'proj/app/tsconfig.json': '{}' })
    const withPath = { ...spec, options: { tsconfig: '<rootDir>/tsconfig.json' } }
    expect(
      changes(withPath, () =>
        tree.put('proj/app/tsconfig.json', '{"compilerOptions":{"strict":false}}'),
      ),
    ).toBe(true)
  })

  test('a relative babelConfig path starts at cwd', () => {
    const { tree, spec } = apart({ 'proj/babel.json': '{"sourceType":"script"}' })
    const withPath = { ...spec, options: { babelConfig: 'babel.json', isolatedModules: true } }
    expect(changes(withPath, () => tree.put('proj/babel.json', '{"sourceType":"module"}'))).toBe(
      true,
    )
  })

  test('a relative AST transformer starts at cwd', () => {
    const { tree, spec } = apart({ 'proj/ast.js': 'module.exports = { name: "t", version: 1 }\n' })
    const withPath = { ...spec, options: { astTransformers: { before: ['./ast.js'] } } }
    expect(
      changes(withPath, () =>
        tree.put('proj/ast.js', 'module.exports = { name: "t", version: 2 }\n'),
      ),
    ).toBe(true)
  })

  test('TS_JEST_HOOKS starts at cwd and is read when the key is made', () => {
    const { tree, spec } = apart({ 'proj/hooks.js': 'module.exports = {}\n' })
    const withHooks = { ...spec, env: { TS_JEST_HOOKS: './hooks.js' } }
    expect(changes(withHooks, () => tree.put('proj/hooks.js', 'module.exports = { x: 1 }\n'))).toBe(
      true,
    )
  })
})

describe('ts-jest key: the import closure declines what it cannot place', () => {
  let setup: ReturnType<typeof project>
  beforeEach(() => {
    setup = project()
  })

  test('a relative import that is no file declines', () => {
    const spec = { ...setup.spec, source: "import './nope'\n" }
    setup.tree.put('src/a.ts', "import './nope'\n")
    expect(declinedWith(spec)).toContain('resolves to no file')
  })

  test('a paths-matched import that is no file declines', () => {
    setup.tree.put('src/a.ts', "import '@lib/gone'\n")
    setup.tree.put(
      'tsconfig.json',
      '{"compilerOptions":{"baseUrl":".","paths":{"@lib/*":["lib/*"]}}}',
    )
    expect(declinedWith({ ...setup.spec, source: "import '@lib/gone'\n" })).toContain(
      'resolves to no file',
    )
  })

  test('a bare package that is not installed does not decline', () => {
    setup.tree.put('src/a.ts', "import 'left-pad'\n")
    expect(declinedWith({ ...setup.spec, source: "import 'left-pad'\n" })).toBeNull()
  })

  test('${configDir} in paths and baseUrl is the directory of the config ts-jest loads', () => {
    setup.tree.put('src/a.ts', "import '@lib/c'\n")
    setup.tree.put('lib/c.ts', 'export const c = 1\n')
    setup.tree.put(
      'tsconfig.json',
      JSON.stringify({ compilerOptions: { paths: { '@lib/*': ['${configDir}/lib/*'] } } }),
    )
    const spec = { ...setup.spec, source: "import '@lib/c'\n" }
    expect(changes(spec, () => setup.tree.put('lib/c.ts', 'export const c = 2\n'))).toBe(true)
  })

  test("a directory import's package.json types, typings and main name the file", () => {
    setup.tree.put('src/a.ts', "import './pkg'\n")
    setup.tree.put('src/pkg/package.json', '{"types":"./lib/types.d.ts"}')
    setup.tree.put('src/pkg/lib/types.d.ts', 'export {}\n')
    const spec = { ...setup.spec, source: "import './pkg'\n" }
    expect(
      changes(spec, () => setup.tree.put('src/pkg/lib/types.d.ts', 'export type T = 1\n')),
    ).toBe(true)
    setup.tree.put('src/pkg/package.json', '{"main":"./lib/entry"}')
    setup.tree.put('src/pkg/lib/entry.ts', 'export {}\n')
    expect(
      changes(spec, () => setup.tree.put('src/pkg/lib/entry.ts', 'export const e = 1\n')),
    ).toBe(true)
  })

  test('customConditions declines', () => {
    setup.tree.put('tsconfig.json', '{"compilerOptions":{"customConditions":["x"]}}')
    expect(declinedWith(setup.spec)).toContain('customConditions')
  })
})
