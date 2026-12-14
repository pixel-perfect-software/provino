// The Babel inputs a review found missing: the full list of root config names, the plugins, presets
// and `extends` a config names (resolved as Babel resolves them), the cwd and root of the options,
// what a JS config may do before a scan declines, and browserslist's files and packages.
import { createRequire } from 'node:module'
import { afterAll, beforeEach, describe, expect, test } from 'provino'
import { ROOT_CONFIG_NAMES } from './babel-config.ts'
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

function project(extra: Record<string, string> = {}): { tree: Tree; spec: KeyCase } {
  const tree = makeTree({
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
    'node_modules/babel-preset-jest/package.json': JSON.stringify({
      name: 'babel-preset-jest',
      version: '30.5.2',
    }),
    'node_modules/babel-plugin-istanbul/package.json': JSON.stringify({
      name: 'babel-plugin-istanbul',
      version: '7.0.0',
    }),
    'package.json': JSON.stringify({ name: 'app', version: '1.0.0' }),
    'src/a.js': 'export const a = 1\n',
    ...extra,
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

function declinedWith(spec: KeyCase): string | null {
  const key = keyOf(spec)
  return isDeclined(key) ? key.declined : null
}

function changes(spec: KeyCase, change: () => void): boolean {
  const before = keyString(spec)
  change()
  return keyString(spec) !== before
}

describe('babel root config names', () => {
  test("are @babel/core's own list", () => {
    const core = createRequire(import.meta.url)('@babel/core/lib/config/files/index.js')
    expect([...ROOT_CONFIG_NAMES].sort()).toEqual([...core.ROOT_CONFIG_FILENAMES].sort())
  })

  test('babel.config.ts and babel.config.mts are inputs', () => {
    for (const name of ['babel.config.ts', 'babel.config.mts']) {
      const { tree, spec } = project()
      expect(changes(spec, () => tree.put(name, 'export default {}\n'))).toBe(true)
    }
  })
})

describe('plugins, presets and extends a config names', () => {
  let setup: ReturnType<typeof project>
  beforeEach(() => {
    setup = project({
      'babel.config.json': '{"plugins":["./tools/plugin.js"]}',
      'tools/plugin.js': 'module.exports = () => ({})\n',
    })
  })

  test('a local plugin file is hashed', () => {
    expect(
      changes(setup.spec, () =>
        setup.tree.put('tools/plugin.js', 'module.exports = () => ({ name: "x" })\n'),
      ),
    ).toBe(true)
  })

  test('a local plugin file is scanned: what it requires is an input', () => {
    setup.tree.put('tools/plugin.js', "module.exports = require('./inner')\n")
    setup.tree.put('tools/inner.js', 'module.exports = () => ({})\n')
    expect(
      changes(setup.spec, () =>
        setup.tree.put('tools/inner.js', 'module.exports = () => ({ a: 1 })\n'),
      ),
    ).toBe(true)
  })

  test('a plugin that cannot be resolved declines', () => {
    setup.tree.put('babel.config.json', '{"plugins":["./tools/gone.js"]}')
    expect(declinedWith(setup.spec)).toContain('cannot be resolved')
    setup.tree.put('babel.config.json', '{"plugins":["not-installed"]}')
    expect(declinedWith(setup.spec)).toContain('cannot be resolved')
  })

  test('a plugin inside node_modules is its version', () => {
    setup.tree.put('babel.config.json', '{"plugins":["p"]}')
    expect(
      changes(setup.spec, () =>
        setup.tree.put(
          'node_modules/babel-plugin-p/package.json',
          JSON.stringify({ name: 'babel-plugin-p', version: '2.0.0' }),
        ),
      ),
    ).toBe(true)
  })

  test('a workspace link outside node_modules is hashed and scanned', () => {
    setup.tree.put(
      'packages/ws-plugin/package.json',
      JSON.stringify({ name: 'ws-plugin', version: '1.0.0' }),
    )
    setup.tree.put('packages/ws-plugin/index.js', 'module.exports = () => ({})\n')
    setup.tree.link('node_modules/babel-plugin-ws', 'packages/ws-plugin')
    setup.tree.put('babel.config.json', '{"plugins":["ws"]}')
    expect(
      changes(setup.spec, () =>
        setup.tree.put('packages/ws-plugin/index.js', 'module.exports = () => ({ a: 1 })\n'),
      ),
    ).toBe(true)
  })

  test('presets and plugins in the transformer options, and in env and overrides, are resolved', () => {
    const spec = { ...setup.spec, options: { presets: ['./tools/preset.js'] } }
    setup.tree.put('tools/preset.js', 'module.exports = () => ({})\n')
    expect(
      changes(spec, () => setup.tree.put('tools/preset.js', 'module.exports = () => ({ a: 1 })\n')),
    ).toBe(true)
    setup.tree.put(
      'babel.config.json',
      '{"env":{"test":{"plugins":["./tools/env.js"]}},"overrides":[{"presets":["./tools/over.js"]}]}',
    )
    setup.tree.put('tools/env.js', 'module.exports = () => ({})\n')
    setup.tree.put('tools/over.js', 'module.exports = () => ({})\n')
    expect(
      changes(setup.spec, () =>
        setup.tree.put('tools/env.js', 'module.exports = () => ({ a: 1 })\n'),
      ),
    ).toBe(true)
    expect(
      changes(setup.spec, () =>
        setup.tree.put('tools/over.js', 'module.exports = () => ({ a: 1 })\n'),
      ),
    ).toBe(true)
  })

  test('a bare or absolute extends is followed', () => {
    setup.tree.put('babel.config.json', '{"extends":"./shared/base.json"}')
    setup.tree.put('shared/base.json', '{"plugins":["./plugin.js"]}')
    setup.tree.put('shared/plugin.js', 'module.exports = () => ({})\n')
    expect(
      changes(setup.spec, () =>
        setup.tree.put('shared/plugin.js', 'module.exports = () => ({ a: 1 })\n'),
      ),
    ).toBe(true)
    setup.tree.put(
      'babel.config.json',
      JSON.stringify({ extends: setup.tree.path('shared/base.json') }),
    )
    expect(
      changes(setup.spec, () =>
        setup.tree.put('shared/plugin.js', 'module.exports = () => ({ a: 2 })\n'),
      ),
    ).toBe(true)
  })

  test('plugins named in a JS config are resolved', () => {
    setup.tree.remove('babel.config.json')
    setup.tree.put(
      'babel.config.js',
      "module.exports = { plugins: ['./tools/plugin.js'], presets: [['a', {}]] }\n",
    )
    expect(
      changes(setup.spec, () =>
        setup.tree.put('tools/plugin.js', 'module.exports = () => ({ a: 3 })\n'),
      ),
    ).toBe(true)
    setup.tree.put('babel.config.js', "module.exports = { plugins: ['./tools/nope.js'] }\n")
    expect(declinedWith(setup.spec)).toContain('cannot be resolved')
    setup.tree.put('babel.config.js', 'module.exports = { plugins: somePlugins }\n')
    expect(declinedWith(setup.spec)).toContain('plugins')
  })

  test('the babel key of a package.json names plugins too', () => {
    setup.tree.remove('babel.config.json')
    setup.tree.put(
      'package.json',
      JSON.stringify({ name: 'app', babel: { plugins: ['./tools/plugin.js'] } }),
    )
    expect(
      changes(setup.spec, () =>
        setup.tree.put('tools/plugin.js', 'module.exports = () => ({ a: 4 })\n'),
      ),
    ).toBe(true)
  })
})

describe('babel cwd and root', () => {
  function apart(): { tree: Tree; spec: KeyCase } {
    const made = project({
      'proj/app/package.json': '{"name":"app"}',
      'proj/app/src/a.js': 'export const a = 1\n',
      'proj/other.json': '{}',
    })
    return {
      tree: made.tree,
      spec: {
        ...made.spec,
        filename: made.tree.path('proj/app/src/a.js'),
        config: { cwd: made.tree.path('proj'), rootDir: made.tree.path('proj/app') },
      },
    }
  }

  test('a relative configFile resolves against cwd, not root', () => {
    const { tree, spec } = apart()
    const withFile = { ...spec, options: { configFile: './other.json' } }
    expect(changes(withFile, () => tree.put('proj/other.json', '{"sourceType":"script"}'))).toBe(
      true,
    )
  })

  test('a root in the options overrides rootDir, resolved against cwd', () => {
    const { tree, spec } = apart()
    const withRoot = { ...spec, options: { root: './app/inner' } }
    expect(changes(withRoot, () => tree.put('proj/app/inner/babel.config.json', '{}'))).toBe(true)
    expect(changes(withRoot, () => tree.put('proj/app/babel.config.json', '{}'))).toBe(false)
  })

  test("a cwd in the options overrides Jest's", () => {
    const { tree, spec } = apart()
    const withCwd = { ...spec, options: { cwd: tree.path('cwdB'), configFile: './cfg.json' } }
    tree.put('cwdB/cfg.json', '{}')
    expect(changes(withCwd, () => tree.put('cwdB/cfg.json', '{"sourceType":"script"}'))).toBe(true)
  })
})

describe('js config scan declines', () => {
  const configs: Record<string, string> = {
    'process as a value': 'const p = process\nmodule.exports = {}\n',
    "process['env']": "module.exports = { a: process['env'].X }\n",
    'process.cwd()': 'module.exports = { a: process.cwd() }\n',
    'destructured env': 'const { env } = process\nmodule.exports = { a: env.X }\n',
    "require('process')": "module.exports = { a: require('process').env.X }\n",
    "require('node:process')": "module.exports = { a: require('node:process').env.X }\n",
    "import of 'process'": "import process from 'process'\nexport default {}\n",
    "import of 'node:process'": "import process from 'node:process'\nexport default {}\n",
    'globalThis.process': 'module.exports = { a: globalThis.process.env.X }\n',
    'module.require': "module.exports = { a: module.require('./x') }\n",
    createRequire: "const { createRequire } = require('module')\nmodule.exports = {}\n",
    'require.resolve with a computed argument': 'module.exports = { a: require.resolve(name) }\n',
    "require('fs')": "const fs = require('fs')\nmodule.exports = {}\n",
    "require('node:fs')": "const fs = require('node:fs')\nmodule.exports = {}\n",
    "import of 'fs/promises'": "import { readFile } from 'fs/promises'\nexport default {}\n",
    "import('fs')": "module.exports = import('fs')\n",
  }
  for (const [name, text] of Object.entries(configs)) {
    test(`${name} declines`, () => {
      const { spec } = project({ 'babel.config.cjs': text })
      expect(declinedWith(spec)).not.toBeNull()
    })
  }

  test('a literal process.env read does not decline, and is read when the key is made', () => {
    const { spec } = project({
      'babel.config.cjs': "module.exports = { a: process.env.X, b: process.env['Y'] }\n",
    })
    expect(keyString({ ...spec, env: { X: '1' } })).not.toBe(
      keyString({ ...spec, env: { X: '2' } }),
    )
    expect(keyString({ ...spec, env: { Y: '1' } })).not.toBe(
      keyString({ ...spec, env: { Y: '2' } }),
    )
  })

  test('require.resolve with a literal argument is followed', () => {
    const { tree, spec } = project({
      'babel.config.cjs': "module.exports = { a: require.resolve('./helper') }\n",
      'helper.js': 'module.exports = 1\n',
    })
    expect(changes(spec, () => tree.put('helper.js', 'module.exports = 2\n'))).toBe(true)
  })

  test('a literal path is probed with extensions and a script among them is scanned', () => {
    const { tree, spec } = project({
      'babel.config.cjs': "module.exports = { a: './helper' }\n",
      'helper.js': "module.exports = require('./deeper')\n",
      'deeper.js': 'module.exports = 1\n',
    })
    expect(changes(spec, () => tree.put('deeper.js', 'module.exports = 2\n'))).toBe(true)
  })

  test('a bare require of a workspace link outside node_modules is scanned', () => {
    const { tree, spec } = project({
      'babel.config.cjs': "module.exports = { a: require('ws-helper') }\n",
      'packages/ws-helper/package.json': JSON.stringify({ name: 'ws-helper', version: '1.0.0' }),
      'packages/ws-helper/index.js': 'module.exports = 1\n',
    })
    tree.link('node_modules/ws-helper', 'packages/ws-helper')
    expect(
      changes(spec, () => tree.put('packages/ws-helper/index.js', 'module.exports = 2\n')),
    ).toBe(true)
  })

  test('a bare require that does not resolve declines', () => {
    const { spec } = project({
      'babel.config.cjs': "module.exports = { a: require('missing-package') }\n",
    })
    expect(declinedWith(spec)).toContain('cannot be resolved')
  })
})

describe('browserslist inputs', () => {
  let setup: ReturnType<typeof project>
  beforeEach(() => {
    setup = project()
  })

  test('an extends in a package.json browserslist entry declines', () => {
    setup.tree.put(
      'package.json',
      JSON.stringify({ name: 'app', browserslist: ['extends browserslist-config-x'] }),
    )
    expect(declinedWith(setup.spec)).toContain('extends')
    setup.tree.put(
      'package.json',
      JSON.stringify({
        name: 'app',
        browserslist: { production: ['extends browserslist-config-x'] },
      }),
    )
    expect(declinedWith(setup.spec)).toContain('extends')
  })

  test('the files BROWSERSLIST_CONFIG and BROWSERSLIST_STATS name are hashed', () => {
    setup.tree.put('queries.txt', 'last 1 chrome version\n')
    setup.tree.put('stats.json', '{}')
    const withConfig = {
      ...setup.spec,
      env: { BROWSERSLIST_CONFIG: setup.tree.path('queries.txt') },
    }
    expect(
      changes(withConfig, () => setup.tree.put('queries.txt', 'last 2 chrome versions\n')),
    ).toBe(true)
    const withStats = { ...setup.spec, env: { BROWSERSLIST_STATS: setup.tree.path('stats.json') } }
    expect(changes(withStats, () => setup.tree.put('stats.json', '{"chrome":{"1":1}}'))).toBe(true)
  })

  test('the file a browserslistConfigFile option names is hashed', () => {
    setup.tree.put('bl.txt', 'last 1 chrome version\n')
    const spec = { ...setup.spec, options: { browserslistConfigFile: 'bl.txt' } }
    expect(changes(spec, () => setup.tree.put('bl.txt', 'last 2 chrome versions\n'))).toBe(true)
  })

  test("browserslist is read from Babel's root as well as the file's directory", () => {
    setup.tree.put('app/package.json', '{"name":"app2"}')
    setup.tree.put('app/src/a.js', 'x')
    const spec = {
      ...setup.spec,
      filename: setup.tree.path('app/src/a.js'),
      options: { root: setup.tree.path('rootB') },
      config: { rootDir: setup.tree.path('app'), cwd: setup.tree.path('app') },
    }
    setup.tree.put('rootB/package.json', '{"name":"b"}')
    expect(
      changes(spec, () => setup.tree.put('rootB/.browserslistrc', 'last 1 chrome version\n')),
    ).toBe(true)
  })

  test('the browserslist and caniuse-lite versions found from @babel/helper-compilation-targets are inputs', () => {
    for (const name of ['browserslist', 'caniuse-lite']) {
      expect(
        changes(setup.spec, () =>
          setup.tree.put(
            `node_modules/${name}/package.json`,
            JSON.stringify({ name, version: '99.0.0' }),
          ),
        ),
      ).toBe(true)
    }
  })
})
