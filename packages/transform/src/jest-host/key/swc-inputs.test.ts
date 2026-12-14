// @swc/jest's key, the inputs a review found missing: what a .swcrc may hold that a key can't list,
// swc's own coverage plugin, the environment variables swc folds into its output.
import { afterAll, beforeEach, describe, expect, test } from 'provino'
import { isDeclined } from './context.ts'
import { swcJestRecipe } from './swc-jest.ts'
import { type KeyCase, keyOf, makeTree, type Tree } from './test-support.ts'

const trees: Tree[] = []
afterAll(() => {
  for (const tree of trees) tree.cleanup()
})

function project(): { tree: Tree; spec: KeyCase } {
  const tree = makeTree({
    'node_modules/@swc/jest/package.json': JSON.stringify({ name: '@swc/jest', version: '0.2.39' }),
    'node_modules/@swc/core/package.json': JSON.stringify({
      name: '@swc/core',
      version: '1.16.22',
    }),
    'src/a.ts': 'export const a = 1\n',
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

function declinedWith(spec: KeyCase): string | null {
  const key = keyOf(spec)
  return isDeclined(key) ? key.declined : null
}

function keyString(spec: KeyCase): string {
  const key = keyOf(spec)
  if (isDeclined(key)) throw new Error(`declined: ${key.declined}`)
  return key
}

describe('@swc/jest key: what declines', () => {
  let setup: ReturnType<typeof project>
  beforeEach(() => {
    setup = project()
  })

  test('plugins in the .swcrc at the working directory (JSONC, options empty)', () => {
    setup.tree.put('.swcrc', '// swc\n{ "jsc": { "experimental": { "plugins": [["x", {}]] } }, }')
    expect(declinedWith(setup.spec)).toContain('plugins')
  })

  test('plugins in a .swcrc above the file, in an array of configs, and in a configFile', () => {
    setup.tree.put('src/.swcrc', '[{"jsc":{"experimental":{"plugins":[["x",{}]]}}}]')
    expect(declinedWith(setup.spec)).toContain('plugins')
    setup.tree.remove('src/.swcrc')
    setup.tree.put('swc.json', '{"jsc":{"experimental":{"plugins":[["x",{}]]}}}')
    expect(declinedWith({ ...setup.spec, options: { configFile: 'swc.json' } })).toContain(
      'plugins',
    )
  })

  test('a .swcrc that does not parse declines; one that is fine does not', () => {
    setup.tree.put('.swcrc', '{ jsc: ')
    expect(declinedWith(setup.spec)).toContain('cannot be parsed')
    setup.tree.put('.swcrc', '{ "jsc": { "target": "es2020" } }')
    expect(declinedWith(setup.spec)).toBeNull()
  })

  test('jsc.paths declines', () => {
    expect(declinedWith({ ...setup.spec, options: { jsc: { paths: { a: ['b'] } } } })).toContain(
      'jsc.paths',
    )
    setup.tree.put('.swcrc', '{"jsc":{"paths":{"a":["b"]}}}')
    expect(declinedWith(setup.spec)).toContain('jsc.paths')
  })

  test('customCoverageInstrumentation declines for a file that is instrumented, and only then', () => {
    const options = { experimental: { customCoverageInstrumentation: { enabled: true } } }
    expect(declinedWith({ ...setup.spec, options, instrument: true })).toContain(
      'customCoverageInstrumentation',
    )
    expect(declinedWith({ ...setup.spec, options, instrument: false })).toBeNull()
    expect(declinedWith({ ...setup.spec, instrument: true })).toBeNull()
  })
})

describe('@swc/jest key: environment folded into the output', () => {
  test('the variables jsc.transform.optimizer.globals.envs names are inputs', () => {
    const { spec } = project()
    const options = { jsc: { transform: { optimizer: { globals: { envs: ['API_URL'] } } } } }
    const withEnvs = { ...spec, options }
    expect(keyString({ ...withEnvs, env: { API_URL: 'a' } })).not.toBe(
      keyString({ ...withEnvs, env: { API_URL: 'b' } }),
    )
    expect(keyString({ ...withEnvs, env: { OTHER: 'a' } })).toBe(
      keyString({ ...withEnvs, env: { OTHER: 'b' } }),
    )
  })

  test('the same from a .swcrc above the file', () => {
    const { tree, spec } = project()
    tree.put('.swcrc', '{"jsc":{"transform":{"optimizer":{"globals":{"envs":["API_URL"]}}}}}')
    expect(keyString({ ...spec, env: { API_URL: 'a' } })).not.toBe(
      keyString({ ...spec, env: { API_URL: 'b' } }),
    )
  })
})
