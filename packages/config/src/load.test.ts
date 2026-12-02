import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { symlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { ConfigEnv } from '@provino/types'
import { afterAll, beforeAll, describe, test } from 'provino'
import { ConfigError } from './errors.ts'
import { makeTempDir, rejectsWith, type TempDir } from './internal/test-support.ts'
import { loadConfigFile, loadProject } from './load.ts'

const LOAD_URL = new URL('./load.ts', import.meta.url).href

const ENV: ConfigEnv = { command: 'run', mode: 'test' }

describe('loadConfigFile', () => {
  let temp: TempDir
  beforeAll(async () => {
    temp = await makeTempDir()
  })
  afterAll(() => temp.dispose())

  test('returns the default export of an .mjs file', async () => {
    const path = await temp.write(
      'plain.mjs',
      "export default { name: 'plain', include: ['a/**'] }\n",
    )
    assert.deepEqual(await loadConfigFile(path, ENV), { name: 'plain', include: ['a/**'] })
  })

  test('calls a default-exported function with the ConfigEnv', async () => {
    const path = await temp.write(
      'fn.mjs',
      "export default (env) => ({ name: env.command + ':' + env.mode })\n",
    )
    assert.deepEqual(await loadConfigFile(path, { command: 'watch', mode: 'dev' }), {
      name: 'watch:dev',
    })
  })

  test('awaits an async function', async () => {
    const path = await temp.write('async.mjs', "export default async () => ({ name: 'async' })\n")
    assert.deepEqual(await loadConfigFile(path, ENV), { name: 'async' })
  })

  test('loads a .ts file through Node, types stripped', async () => {
    const path = await temp.write(
      'typed.ts',
      "const name: string = 'typed'\nexport default { name } satisfies Record<string, unknown>\n",
    )
    assert.deepEqual(await loadConfigFile(path, ENV), { name: 'typed' })
  })

  test('loads a .mts file', async () => {
    const path = await temp.write('typed.mts', "export default { name: 'mts' as string }\n")
    assert.deepEqual(await loadConfigFile(path, ENV), { name: 'mts' })
  })

  test('loads a .cjs file: module.exports is the default export', async () => {
    const path = await temp.write('config.cjs', "module.exports = { name: 'cjs' }\n")
    assert.deepEqual(await loadConfigFile(path, ENV), { name: 'cjs' })
  })

  test('unwraps a CommonJS config compiled from `export default` (__esModule)', async () => {
    const path = await temp.write(
      'compiled.cjs',
      "Object.defineProperty(exports, '__esModule', { value: true })\nexports.default = { name: 'compiled' }\n",
    )
    assert.deepEqual(await loadConfigFile(path, ENV), { name: 'compiled' })
    const plain = await temp.write(
      'compiled-enumerable.cjs',
      "exports.__esModule = true\nexports.default = () => ({ name: 'compiled-fn' })\n",
    )
    assert.deepEqual(await loadConfigFile(plain, ENV), { name: 'compiled-fn' })
  })

  test('a missing file is CONFIG_LOAD_FAILED, with the import error as the cause', async () => {
    const error = await rejectsWith(
      loadConfigFile(`${temp.dir}/nope.mjs`, ENV),
      'CONFIG_LOAD_FAILED',
    )
    assert.ok(error.cause instanceof Error)
    assert.match(error.message, /nope\.mjs/)
  })

  test('a file that throws while loading is CONFIG_LOAD_FAILED', async () => {
    const path = await temp.write('throws.mjs', "throw new Error('boom in config')\n")
    const error = await rejectsWith(loadConfigFile(path, ENV), 'CONFIG_LOAD_FAILED')
    assert.ok(error.cause instanceof Error)
    assert.equal(error.cause.message, 'boom in config')
  })

  test('a syntax error is CONFIG_LOAD_FAILED', async () => {
    const path = await temp.write('syntax.mjs', 'export default {\n')
    const error = await rejectsWith(loadConfigFile(path, ENV), 'CONFIG_LOAD_FAILED')
    assert.ok(error.cause instanceof SyntaxError)
  })

  test('a config function that throws is CONFIG_LOAD_FAILED, and so is a rejection', async () => {
    const sync = await temp.write(
      'fn-throws.mjs',
      "export default () => { throw new Error('sync boom') }\n",
    )
    const error = await rejectsWith(loadConfigFile(sync, ENV), 'CONFIG_LOAD_FAILED')
    assert.ok(error.cause instanceof Error)
    assert.equal(error.cause.message, 'sync boom')
    const rejecting = await temp.write(
      'fn-rejects.mjs',
      "export default async () => { throw new Error('async boom') }\n",
    )
    const rejected = await rejectsWith(loadConfigFile(rejecting, ENV), 'CONFIG_LOAD_FAILED')
    assert.ok(rejected.cause instanceof Error)
    assert.equal(rejected.cause.message, 'async boom')
  })

  test('a file with no default export is CONFIG_INVALID', async () => {
    const path = await temp.write('no-default.mjs', 'export const name = 1\n')
    const error = await rejectsWith(loadConfigFile(path, ENV), 'CONFIG_INVALID')
    assert.match(error.message, /no default export/)
  })

  const NOT_OBJECTS: readonly (readonly [string, string])[] = [
    ['a string', "'text'"],
    ['a number', '3'],
    ['null', 'null'],
    ['an array', '[]'],
    ['undefined', 'undefined'],
  ]
  for (const [what, expression] of NOT_OBJECTS) {
    test(`a default export of ${what} is CONFIG_INVALID`, async () => {
      const path = await temp.write(
        `not-object-${what.replace(/\W/g, '')}.mjs`,
        `export default ${expression}\n`,
      )
      await rejectsWith(loadConfigFile(path, ENV), 'CONFIG_INVALID')
    })
  }

  test('a function that returns something other than an object is CONFIG_INVALID', async () => {
    const path = await temp.write('fn-number.mjs', 'export default () => 3\n')
    await rejectsWith(loadConfigFile(path, ENV), 'CONFIG_INVALID')
  })

  test('every failure is a ConfigError', async () => {
    const path = await temp.write('any.mjs', 'export default 1\n')
    await assert.rejects(loadConfigFile(path, ENV), ConfigError)
  })
})

describe('loading the same file again', () => {
  let temp: TempDir
  beforeAll(async () => {
    temp = await makeTempDir()
  })
  afterAll(() => temp.dispose())

  const esmSource = (include: string): string =>
    `export default { include: [${JSON.stringify(include)}] }\n`
  const cjsSource = (include: string): string =>
    `module.exports = { include: [${JSON.stringify(include)}] }\n`

  // Node reloads an ES module for a new URL, but a CommonJS one by file name, so both families
  // are covered: the extension alone, and the extension under each `package.json` `type`.
  interface Case {
    readonly name: string
    /** The `type` of a `package.json` written beside the file, if any. */
    readonly packageType?: 'module' | 'commonjs'
    readonly file: string
    readonly source: (include: string) => string
  }
  const CASES: readonly Case[] = [
    { name: '.mjs', file: 'mjs/provino.config.mjs', source: esmSource },
    { name: '.mts', file: 'mts/provino.config.mts', source: esmSource },
    { name: '.cjs', file: 'cjs/provino.config.cjs', source: cjsSource },
    {
      name: '.js in an ES module package',
      packageType: 'module',
      file: 'js-esm/c.js',
      source: esmSource,
    },
    {
      name: '.js in a CommonJS package',
      packageType: 'commonjs',
      file: 'js-cjs/c.js',
      source: cjsSource,
    },
    {
      name: '.ts in an ES module package',
      packageType: 'module',
      file: 'ts-esm/c.ts',
      source: esmSource,
    },
    {
      name: '.ts in a CommonJS package',
      packageType: 'commonjs',
      file: 'ts-cjs/c.ts',
      source: cjsSource,
    },
  ]
  for (const { name, packageType, file, source } of CASES) {
    test(`a ${name} file edited between two loads gives the new contents`, async () => {
      if (packageType !== undefined) {
        const manifest = file.replace(/[^/]+$/, 'package.json')
        await temp.write(manifest, JSON.stringify({ type: packageType }))
      }
      const path = await temp.write(file, source('first/**'))
      assert.deepEqual(await loadConfigFile(path, ENV), { include: ['first/**'] })
      await temp.write(file, source('second/**'))
      assert.deepEqual(await loadConfigFile(path, ENV), { include: ['second/**'] })
      await temp.write(file, source('third/**'))
      assert.deepEqual(await loadConfigFile(path, ENV), { include: ['third/**'] })
    })
  }

  test('a file that reads the environment as it loads sees the environment of each load', async () => {
    const path = await temp.write(
      'module-level-env.mjs',
      'const name = process.env.PROVINO_TEST_LOAD_ENV\nexport default { name }\n',
    )
    const before = process.env.PROVINO_TEST_LOAD_ENV
    try {
      process.env.PROVINO_TEST_LOAD_ENV = 'one'
      assert.deepEqual(await loadConfigFile(path, ENV), { name: 'one' })
      process.env.PROVINO_TEST_LOAD_ENV = 'two'
      assert.deepEqual(await loadConfigFile(path, ENV), { name: 'two' })
    } finally {
      if (before === undefined) delete process.env.PROVINO_TEST_LOAD_ENV
      else process.env.PROVINO_TEST_LOAD_ENV = before
    }
  })

  test('a config function runs again on every load, in ES module and CommonJS files alike', async () => {
    const esm = await temp.write(
      'fn-env.mjs',
      'export default () => ({ name: process.env.PROVINO_TEST_LOAD_ENV })\n',
    )
    const cjs = await temp.write(
      'fn-env.cjs',
      'module.exports = () => ({ name: process.env.PROVINO_TEST_LOAD_ENV })\n',
    )
    const before = process.env.PROVINO_TEST_LOAD_ENV
    try {
      for (const path of [esm, cjs]) {
        process.env.PROVINO_TEST_LOAD_ENV = 'one'
        assert.deepEqual(await loadConfigFile(path, ENV), { name: 'one' }, path)
        process.env.PROVINO_TEST_LOAD_ENV = 'two'
        assert.deepEqual(await loadConfigFile(path, ENV), { name: 'two' }, path)
      }
    } finally {
      if (before === undefined) delete process.env.PROVINO_TEST_LOAD_ENV
      else process.env.PROVINO_TEST_LOAD_ENV = before
    }
  })

  test('a file that is fixed after a failed load loads', async () => {
    const path = await temp.write('fixed-later.mjs', 'export default {\n')
    await rejectsWith(loadConfigFile(path, ENV), 'CONFIG_LOAD_FAILED')
    await temp.write('fixed-later.mjs', esmSource('fixed/**'))
    assert.deepEqual(await loadConfigFile(path, ENV), { include: ['fixed/**'] })
  })

  test('import.meta of an ES module config still names its file', async () => {
    const path = await temp.write(
      'meta/provino.config.mjs',
      'export default { name: import.meta.filename, root: import.meta.dirname }\n',
    )
    assert.deepEqual(await loadConfigFile(path, ENV), { name: path, root: `${temp.dir}/meta` })
  })

  // Two `run()` calls that overlap on one config file load it at once. Unserialized, the second
  // load deletes the first one's CommonJS cache entry before Node runs the module, and Node's own
  // assertion fails (`ERR_INTERNAL_ASSERTION`).
  const countingCjs = (counter: string): string =>
    [
      "const { join } = require('node:path')",
      `globalThis.${counter} = (globalThis.${counter} ?? 0) + 1`,
      'module.exports = { include: [join("src", "**")] }',
      '',
    ].join('\n')

  test('loads of one CommonJS file at the same time all succeed, and each runs the file', async () => {
    const path = await temp.write('at-once/provino.config.cjs', countingCjs('__provinoAtOnceLoads'))
    try {
      const loaded = await Promise.all(Array.from({ length: 4 }, () => loadConfigFile(path, ENV)))
      for (const config of loaded) assert.deepEqual(config, { include: ['src/**'] })
      assert.equal(Reflect.get(globalThis, '__provinoAtOnceLoads'), 4)
    } finally {
      Reflect.deleteProperty(globalThis, '__provinoAtOnceLoads')
    }
  })

  test('loads of one CommonJS file by two spellings of its path at the same time all succeed', async () => {
    const path = await temp.write(
      'spelled/provino.config.cjs',
      countingCjs('__provinoSpelledLoads'),
    )
    await symlink(join(temp.dir, 'spelled'), join(temp.dir, 'spelled-alias'))
    const alias = join(temp.dir, 'spelled-alias', 'provino.config.cjs')
    try {
      const loaded = await Promise.all(
        [path, alias, path, alias].map((file) => loadConfigFile(file, ENV)),
      )
      for (const config of loaded) assert.deepEqual(config, { include: ['src/**'] })
      assert.equal(Reflect.get(globalThis, '__provinoSpelledLoads'), 4)
    } finally {
      Reflect.deleteProperty(globalThis, '__provinoSpelledLoads')
    }
  })

  test('loadProject reads the edited file too', async () => {
    const path = await temp.write('project/provino.config.mjs', esmSource('before/**'))
    const environments = { node: { module: '/env/node.mjs', export: 'nodeEnvironment' } }
    const options = { dialects: [], environments, ci: false }
    assert.deepEqual((await loadProject(path, options)).include, ['before/**'])
    await temp.write('project/provino.config.mjs', esmSource('after/**'))
    assert.deepEqual((await loadProject(path, options)).include, ['after/**'])
  })
})

describe('loadProject', () => {
  let temp: TempDir
  beforeAll(async () => {
    temp = await makeTempDir()
  })
  afterAll(() => temp.dispose())

  const environments = { node: { module: '/env/node.mjs', export: 'nodeEnvironment' } }

  test('loads the file and resolves it against its own directory', async () => {
    const path = await temp.write(
      'nested/provino.config.mjs',
      "export default { name: 'app', root: '..', include: ['t/**/*.test.ts'] }\n",
    )
    const project = await loadProject(path, { dialects: [], environments, ci: true })
    assert.equal(project.name, 'app')
    assert.equal(project.rootDir, temp.dir)
    assert.deepEqual(project.include, ['t/**/*.test.ts'])
    assert.equal(project.config.ci, true)
  })

  test('hands the config function the env it was given, else run/test', async () => {
    const path = await temp.write(
      'by-env.mjs',
      "export default (env) => ({ name: env.command + '/' + env.mode })\n",
    )
    const base = { dialects: [], environments, ci: false }
    assert.equal((await loadProject(path, base)).name, 'run/test')
    const watch = await loadProject(path, { ...base, env: { command: 'watch', mode: 'dev' } })
    assert.equal(watch.name, 'watch/dev')
  })

  test('a load failure stays a ConfigError', async () => {
    await rejectsWith(
      loadProject(`${temp.dir}/missing.mjs`, { dialects: [], environments, ci: false }),
      'CONFIG_LOAD_FAILED',
    )
  })
})

/**
 * Loads `config` with `loadConfigFile` in a plain Node child, outside the Provino worker (whose
 * loader would read the TypeScript itself), and returns what it gave, the error's message, and how
 * many module requests named Oxc or `@provino/transform`.
 */
const NO_STRIP: readonly string[] = ['--experimental-strip-types']

interface ChildLoad {
  readonly value?: unknown
  readonly error?: string
  readonly oxc: number
}

function loadInChild(driver: string, config: string, flags: readonly string[]): ChildLoad {
  const out = spawnSync(process.execPath, [...flags, '--conditions=provino-source', driver], {
    env: {
      ...process.env,
      CONFIG: config,
      LOAD_URL,
      ...(flags === NO_STRIP ? { NO_STRIP: '1' } : {}),
    },
    encoding: 'utf8',
  })
  const last = out.stdout.trim().split('\n').at(-1) ?? ''
  assert.ok(last.startsWith('{'), `no result from the child: ${out.stderr}`)
  return JSON.parse(last) as ChildLoad
}

describe('loadConfigFile: a TypeScript config Node cannot load', () => {
  let temp: TempDir
  let driver: string
  beforeAll(async () => {
    temp = await makeTempDir()
    driver = await temp.write(
      'driver.mjs',
      [
        "import { registerHooks } from 'node:module'",
        'const seen = []',
        "if (process.env.NO_STRIP) Object.defineProperty(process.features, 'typescript', { value: false })",
        'registerHooks({ resolve(s, c, next) { seen.push(s); return next(s, c) } })',
        'const { loadConfigFile } = await import(process.env.LOAD_URL)',
        'const oxc = () => seen.filter((s) => /oxc|provino.transform/.test(s)).length',
        'try {',
        "  const value = await loadConfigFile(process.env.CONFIG, { command: 'run', mode: 'test' })",
        '  console.log(JSON.stringify({ value, oxc: oxc() }))',
        '} catch (e) {',
        '  const cause = e.cause ?? e',
        '  console.log(JSON.stringify({ error: String(cause.stack ?? cause.message), oxc: oxc() }))',
        '}',
        '',
      ].join('\n'),
    )
  })
  afterAll(() => temp.dispose())

  const STRIP = ['--experimental-strip-types']

  test('loads a config with an enum', async () => {
    const path = await temp.write(
      'enum/provino.config.ts',
      'enum Mode { Fast = "fast" }\nexport default { name: Mode.Fast }\n',
    )
    assert.deepEqual(loadInChild(driver, path, STRIP).value, { name: 'fast' })
  })

  test('loads a config with a parameter property and a namespace with values', async () => {
    const path = await temp.write(
      'param/provino.config.mts',
      [
        'class Box { constructor(public readonly value: string) {} }',
        'namespace Names { export const base = "ns" }',
        'export default { name: new Box(Names.base).value }',
        '',
      ].join('\n'),
    )
    assert.deepEqual(loadInChild(driver, path, STRIP).value, { name: 'ns' })
  })

  test('loads a .cts config with an enum', async () => {
    const path = await temp.write(
      'cts/provino.config.cts',
      'enum E { A = 1 }\nmodule.exports = { name: String(E.A) }\n',
    )
    assert.deepEqual(loadInChild(driver, path, STRIP).value, { name: '1' })
  })

  test('loads a local .ts helper with an enum, imported by a plain config', async () => {
    await temp.write('helper/modes.ts', 'export enum Mode { Fast = "fast" }\n')
    const path = await temp.write(
      'helper/provino.config.ts',
      'import { Mode } from "./modes.ts"\nexport default { name: Mode.Fast }\n',
    )
    assert.deepEqual(loadInChild(driver, path, STRIP).value, { name: 'fast' })
  })

  test('a syntax error names the config file and its line', async () => {
    const path = await temp.write(
      'bad/provino.config.ts',
      'enum E { A }\nexport default {\n  name: ,\n}\n',
    )
    assert.match(loadInChild(driver, path, STRIP).error ?? '', /provino\.config\.ts:3/)
  })

  test('a throw in the config points at the config line', async () => {
    const path = await temp.write(
      'throws/provino.config.ts',
      'enum E { A }\nconst x: number = E.A\nexport default () => 1\nthrow new Error("boom")\n',
    )
    const { error } = loadInChild(driver, path, [...STRIP, '--enable-source-maps'])
    assert.match(error ?? '', /boom[\s\S]*provino\.config\.ts:4/)
  })

  test('a config Node strips loads no Oxc module', async () => {
    const path = await temp.write(
      'plain/provino.config.ts',
      'const n: string = "p"\nexport default { name: n }\n',
    )
    const loaded = loadInChild(driver, path, STRIP)
    assert.deepEqual(loaded.value, { name: 'p' })
    assert.equal(loaded.oxc, 0)
  })

  test('on a Node that does not strip, every .ts config goes through Oxc', async () => {
    const path = await temp.write(
      'off/provino.config.ts',
      'enum E { A = "a" }\nexport default { name: E.A }\n',
    )
    const loaded = loadInChild(driver, path, NO_STRIP)
    assert.deepEqual(loaded.value, { name: 'a' })
    assert.ok(loaded.oxc > 0)
  })
})
