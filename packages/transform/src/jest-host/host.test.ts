// T3.8: the Jest transformer host, against the three real transformers the brief names (babel-jest
// 30.5.2, ts-jest 29.4 on TypeScript 5.9.3 and @swc/jest 0.2.39) on the rebuilt fixture
// `fixtures/jest-host`: a TypeScript test whose `jest.mock` calls sit below its imports, a factory
// reading a `mock`-prefixed variable and a `__mocks__` file. The same fixture runs end to end, with
// real Jest's statuses beside it, in `packages/provino/test/transformers.test.ts`.
import assert from 'node:assert/strict'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { JsonValue, SerializedTransformConfig, TransformRequest } from '@provino/types'
import { afterAll, describe, test } from 'provino'
import { blockPolicy } from '../hoist/test-policies.ts'
import { createPipeline } from '../pipeline.ts'
import { createJestHost } from './index.ts'

const fixture = fileURLToPath(new URL('../../fixtures/jest-host/', import.meta.url)).replace(
  /\/$/,
  '',
)
const testFile = join(fixture, 'src/greeter.test.ts')
// Scratch files go here: git-ignored, and skipped by the boundaries scan (which lists the rest of
// the fixture, so a test never writes there). Other test files (`warm-load.test.ts`, the
// stand-in's) keep their own directories under it while this file runs, so only what this file
// made is removed: removing `work` itself took a sibling's project away mid-test, and a cache write
// that fails is silent, so its second run missed the cache.
const work = join(fixture, '.work')
const source = readFileSync(testFile, 'utf8')

const temps: string[] = []
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true })
})

function projectConfig(rootDir: string): Record<string, JsonValue> {
  return {
    rootDir,
    cwd: rootDir,
    id: 'fixture',
    globals: {},
    testMatch: [],
    testRegex: [],
    moduleFileExtensions: ['js', 'ts'],
    transform: [],
    extensionsToTreatAsEsm: [],
    testPathIgnorePatterns: [],
    cacheDirectory: join(rootDir, '.work', 'cache'),
    fakeTimers: {},
    setupFiles: [],
    testEnvironmentOptions: {},
    injectGlobals: true,
  }
}

function request(filename: string, text: string): TransformRequest {
  return { filename, source: text, role: 'test', consumer: 'require', instrument: false }
}

function config(
  module: string,
  options: JsonValue,
  extra: Partial<SerializedTransformConfig> = {},
  pattern = '^.+\\.tsx?$',
): SerializedTransformConfig {
  return {
    rules: [{ pattern, transformer: { module, export: 'default' }, options }],
    ignorePatterns: ['/node_modules/'],
    config: projectConfig(fixture),
    hoistedMarkers: ['_getJestObj'],
    ...extra,
  }
}

const tools = {
  'babel-jest': { module: fileURLToPath(import.meta.resolve('babel-jest')), options: {} },
  'ts-jest': {
    module: fileURLToPath(import.meta.resolve('ts-jest')),
    options: { tsconfig: 'tsconfig.json', diagnostics: false },
  },
  '@swc/jest': {
    module: fileURLToPath(import.meta.resolve('@swc/jest')),
    options: { jsc: { parser: { syntax: 'typescript' }, target: 'es2022' } },
  },
} as const

function count(text: string, needle: string): number {
  return text.split(needle).length - 1
}

describe('the three real transformers on the fixture', () => {
  for (const [name, tool] of Object.entries(tools)) {
    test(`${name}: types are erased and each mock call is hoisted once, above the requires`, async () => {
      const host = await createJestHost(config(tool.module, tool.options))
      assert.equal(host.handles(testFile), true)
      assert.equal(host.handles(join(fixture, 'node_modules/x/index.ts')), false)
      const pipeline = createPipeline({
        root: fixture,
        typescript: 'oxc',
        tsconfig: false,
        hoist: blockPolicy,
        cache: false,
        transformers: host,
      })
      const record = pipeline.transform(request(testFile, source))
      assert.deepEqual(
        record.diagnostics.filter((entry) => entry.severity === 'error'),
        [],
      )
      assert.ok(!record.code.includes(': string'), 'types are erased')
      assert.equal(count(record.code, "mock('./deps')"), 1)
      assert.equal(count(record.code, "mock('./counter'"), 1)
      assert.equal(record.format, 'cjs')
      const firstRequire = record.code.indexOf('require("./')
      assert.ok(record.code.indexOf("mock('./deps')") < firstRequire, 'above the first require')
      assert.ok(record.code.indexOf("mock('./counter'") < firstRequire)
      // babel-plugin-jest-hoist's `_getJestObj` also requires `@jest/globals` (the runner's own).
      assert.deepEqual(
        record.imports.filter((entry) => entry.kind === 'require').map((entry) => entry.specifier),
        name === 'babel-jest'
          ? ['./counter.ts', './deps.ts', './greeter.ts', '@jest/globals']
          : ['./counter.ts', './deps.ts', './greeter.ts'],
      )
    })

    test(`${name}: its getCacheKey result is on the host and keys the record`, async () => {
      const host = await createJestHost(config(tool.module, tool.options))
      const key = host.cacheKey(request(testFile, source))
      assert.equal(typeof key, 'string')
      assert.ok((key ?? '').length > 0)
      const hosted = host.transform(
        request(testFile, source),
        host.cacheKey(request(testFile, source)),
      )
      assert.equal(hosted.transformerCacheKey, key)
      const pipeline = createPipeline({
        root: fixture,
        typescript: 'oxc',
        tsconfig: false,
        hoist: blockPolicy,
        cache: false,
        transformers: host,
      })
      const first = pipeline.transform(request(testFile, source)).cacheKey
      assert.equal(pipeline.transform(request(testFile, source)).cacheKey, first)
      assert.notEqual(pipeline.transform(request(testFile, `${source}\n`)).cacheKey, first)
      assert.equal(await host.cacheKeyAsync(request(testFile, source)), key)
    })

    test(`${name}: the async form is called as Jest's async path calls it`, async () => {
      const host = await createJestHost(config(tool.module, tool.options))
      const sync = host.transform(
        request(testFile, source),
        host.cacheKey(request(testFile, source)),
      )
      const async = await host.transformAsync(
        request(testFile, source),
        await host.cacheKeyAsync(request(testFile, source)),
      )
      assert.equal(async.transformerCacheKey, sync.transformerCacheKey)
      assert.ok(async.code.includes("mock('./deps')"))
      // `@swc/jest`'s `processAsync` is always ESM ("async transform is always ESM"), as Jest's
      // native-ESM path wants; the other two give the sync form's CommonJS.
      assert.equal(/^import /m.test(async.code), name === '@swc/jest')
    })
  }

  test('babel-jest hoists by itself and the host leaves it alone; ts-jest and swc meet our hoister, which moves nothing', async () => {
    for (const [name, tool] of Object.entries(tools)) {
      const host = await createJestHost(config(tool.module, tool.options))
      const hosted = host.transform(
        request(testFile, source),
        host.cacheKey(request(testFile, source)),
      )
      const pipeline = createPipeline({
        root: fixture,
        typescript: 'oxc',
        tsconfig: false,
        hoist: blockPolicy,
        cache: false,
        transformers: host,
      })
      const record = pipeline.transform(request(testFile, source))
      if (name === 'babel-jest') {
        assert.ok(hosted.code.includes('_getJestObj'))
        assert.equal(record.code, hosted.code)
        assert.deepEqual(record.staticMocks, [])
      } else {
        assert.ok(!hosted.code.includes('_getJestObj'))
        // The hoister meets calls already at the top and leaves exactly one of each, above the
        // requires; it may move them past a prologue statement.
        assert.equal(count(record.code, "mock('./deps')"), 1)
        assert.equal(count(record.code, "mock('./counter'"), 1)
        assert.equal(record.code.replace(/\s+/g, '').length, hosted.code.replace(/\s+/g, '').length)
      }
    }
  })
})

describe('routing', () => {
  const babel = tools['babel-jest']

  test('the first matching rule wins and a file with none keeps the Oxc path', async () => {
    const host = await createJestHost({
      rules: [
        {
          pattern: '\\.tsx?$',
          transformer: { module: babel.module, export: 'default' },
          options: {},
        },
      ],
      ignorePatterns: [],
      config: projectConfig(fixture),
      hoistedMarkers: [],
    })
    const pipeline = createPipeline({
      root: fixture,
      typescript: 'oxc',
      tsconfig: false,
      hoist: null,
      cache: false,
      transformers: host,
    })
    const js = request(join(fixture, 'x.js'), 'export const a = 1')
    assert.equal(host.handles(js.filename), false)
    // Oxc leaves plain JavaScript as it is.
    assert.equal(pipeline.transform(js).code, js.source)
    assert.notEqual(pipeline.transform(request(testFile, source)).code, source)
  })

  test('transformIgnorePatterns opt a file out, joined with |', async () => {
    const host = await createJestHost(
      config(babel.module, babel.options, { ignorePatterns: ['/skip/', 'greeter\\.test'] }),
    )
    assert.equal(host.handles(testFile), false)
    assert.equal(host.handles(join(fixture, 'src/deps.ts')), true)
    assert.equal(host.handles(join(fixture, 'skip/deps.ts')), false)
  })

  test('the fingerprint moves with the hoisted markers', async () => {
    const one = await createJestHost(config(babel.module, babel.options))
    const other = await createJestHost(
      config(babel.module, babel.options, { hoistedMarkers: ['_getJestObj', '_other'] }),
    )
    assert.notEqual(one.fingerprint, other.fingerprint)
  })

  test('the fingerprint moves with a rule checksMockFactories', async () => {
    const swc = tools['@swc/jest']
    const unchecked = await createJestHost(config(swc.module, swc.options))
    const base = config(swc.module, swc.options)
    const checked = await createJestHost({
      ...base,
      rules: base.rules.map((rule) => ({ ...rule, checksMockFactories: true })),
    })
    assert.notEqual(unchecked.fingerprint, checked.fingerprint)
  })

  for (const name of ['@swc/jest', 'ts-jest'] as const) {
    test(`${name}'s output runs as written: no factory is checked, whatever the rule says`, async () => {
      await outputRunsAsWritten(tools[name])
    })
  }

  /**
   * A factory reading `window` and a module-scope `suffix`, through a real transformer that hoists
   * by itself and checks nothing. ts-jest reads the file from disk, so it is written to a scratch
   * directory under `work`, with a copy of `./deps`, and removed after the file's tests.
   */
  async function outputRunsAsWritten(tool: (typeof tools)[keyof typeof tools]) {
    const outOfScope = [
      "import { f } from './deps'",
      "const suffix = '!'",
      "jest.mock('./deps', () => ({ f: () => window.location.pathname + suffix }))",
      "test('f', () => f())",
      '',
    ].join('\n')
    mkdirSync(work, { recursive: true })
    const dir = mkdtempSync(join(work, 'scope-'))
    temps.push(dir)
    copyFileSync(join(fixture, 'src/deps.ts'), join(dir, 'deps.ts'))
    const file = join(dir, 'scope.test.ts')
    writeFileSync(file, outOfScope)
    const base = config(tool.module, tool.options)
    const records = await Promise.all(
      [false, true].map(async (checksMockFactories) => {
        const host = await createJestHost({
          ...base,
          rules: base.rules.map((rule) => ({ ...rule, checksMockFactories })),
        })
        const pipeline = createPipeline({
          root: fixture,
          typescript: 'oxc',
          tsconfig: false,
          hoist: blockPolicy,
          cache: false,
          transformers: host,
        })
        return pipeline.transform(request(file, outOfScope))
      }),
    )
    for (const record of records) {
      assert.deepEqual(record.diagnostics, [])
      assert.deepEqual(record.staticMocks, [])
      // The transformer's own hoisted call is still in its output, once.
      assert.equal(record.code.split("jest.mock('./deps'").length, 2)
    }
  }

  test('a transformer that throws is a TRANSFORMER_FAILED error on the record', async () => {
    const host = await createJestHost(config(babel.module, babel.options))
    const pipeline = createPipeline({
      root: fixture,
      typescript: 'oxc',
      tsconfig: false,
      hoist: null,
      cache: false,
      transformers: host,
    })
    const record = pipeline.transform(request(testFile, 'const = ;'))
    assert.equal(record.diagnostics[0]?.severity, 'error')
    assert.equal(record.diagnostics[0]?.code, 'TRANSFORMER_FAILED')
    assert.equal(record.diagnostics[0]?.thrown?.name, 'SyntaxError')
  })
})

describe('what a transformer module may be', () => {
  function write(files: Readonly<Record<string, string>>): string {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'provino-jest-host-')))
    temps.push(dir)
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true })
      writeFileSync(join(dir, path), text)
    }
    return dir
  }

  async function hostFor(file: string, options: JsonValue = {}) {
    return await createJestHost(config(file, options, {}, '\\.ts$'))
  }

  const target = request('/project/a.ts', 'const a = 1')

  test('a CommonJS module.exports with createTransformer gets the rule options', async () => {
    const dir = write({
      't.cjs': `module.exports = { createTransformer: (options) => ({ process: (src) => ({ code: '// ' + JSON.stringify(options) + '\\n' + src }) }) }`,
    })
    const host = await hostFor(join(dir, 't.cjs'), { flag: 1 })
    assert.equal(host.transform(target, host.cacheKey(target)).code, '// {"flag":1}\nconst a = 1')
  })

  test('an ES module default export that is the transformer itself', async () => {
    const dir = write({
      't.mjs': `export default { process: (src) => ({ code: src.toUpperCase() }) }`,
    })
    const host = await hostFor(join(dir, 't.mjs'))
    assert.equal(host.transform(target, host.cacheKey(target)).code, 'CONST A = 1')
  })

  test('an ES module with a named createTransformer, which may be async', async () => {
    const dir = write({
      't.mjs': `export const createTransformer = async () => ({ process: (src) => ({ code: src + '!' }) })`,
    })
    const host = await hostFor(join(dir, 't.mjs'))
    assert.equal(host.transform(target, host.cacheKey(target)).code, 'const a = 1!')
  })

  test('a module that is not a transformer is TRANSFORM_TRANSFORMER_INVALID', async () => {
    const dir = write({ 't.cjs': 'module.exports = { nope: 1 }' })
    await assert.rejects(hostFor(join(dir, 't.cjs')), {
      code: 'TRANSFORM_TRANSFORMER_INVALID',
    })
  })

  test('a module that cannot be loaded is TRANSFORM_TRANSFORMER_LOAD_FAILED', async () => {
    await assert.rejects(hostFor(join(tmpdir(), 'provino-no-such-transformer.cjs')), {
      code: 'TRANSFORM_TRANSFORMER_LOAD_FAILED',
    })
  })

  test('processAsync only: the async form works and the sync form says why it cannot', async () => {
    const dir = write({
      't.cjs': `module.exports = { processAsync: async (src) => ({ code: src + '//async' }) }`,
    })
    const host = await hostFor(join(dir, 't.cjs'))
    assert.equal(
      (await host.transformAsync(target, await host.cacheKeyAsync(target))).code,
      'const a = 1//async',
    )
    assert.throws(() => host.transform(target, host.cacheKey(target)), {
      code: 'TRANSFORM_TRANSFORMER_INVALID',
    })
  })

  test('a result with no code string is refused', async () => {
    const dir = write({ 't.cjs': `module.exports = { process: () => ({}) }` })
    const host = await hostFor(join(dir, 't.cjs'))
    assert.throws(() => host.transform(target, host.cacheKey(target)), {
      code: 'TRANSFORM_TRANSFORMER_INVALID',
    })
  })

  test('a map as an object, as JSON text, or inlined in the code is read; none is null', async () => {
    const map = {
      version: 3,
      sources: ['a.ts'],
      names: [],
      mappings: 'AAAA',
    }
    const inline = `//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}`
    const dir = write({
      'object.cjs': `module.exports = { process: (s) => ({ code: s, map: ${JSON.stringify(map)} }) }`,
      'text.cjs': `module.exports = { process: (s) => ({ code: s, map: ${JSON.stringify(JSON.stringify(map))} }) }`,
      'inline.cjs': `module.exports = { process: (s) => ({ code: s + '\\n' + ${JSON.stringify(inline)} }) }`,
      'none.cjs': `module.exports = { process: (s) => ({ code: s }) }`,
    })
    for (const name of ['object', 'text', 'inline']) {
      const host = await hostFor(join(dir, `${name}.cjs`))
      assert.equal(host.transform(target, host.cacheKey(target)).map?.mappings, 'AAAA', name)
    }
    assert.equal((await hostFor(join(dir, 'none.cjs'))).transform(target, null).map, null)
  })

  test('a transformer with no getCacheKey has a null key', async () => {
    const dir = write({ 't.cjs': `module.exports = { process: (s) => ({ code: s }) }` })
    const host = await hostFor(join(dir, 't.cjs'))
    assert.equal(host.cacheKey(target), null)
  })

  test('the options a transformer is called with are the CommonJS path of Jest', async () => {
    const dir = write({
      't.cjs': `module.exports = { process: (s, path, o) => ({ code: '// ' + JSON.stringify({ path, instrument: o.instrument, esm: o.supportsStaticESM, dyn: o.supportsDynamicImport, tla: o.supportsTopLevelAwait, ns: o.supportsExportNamespaceFrom, root: o.config.rootDir, cfg: JSON.parse(o.configString).id, tc: o.transformerConfig }) }) }`,
    })
    const host = await hostFor(join(dir, 't.cjs'), { k: 'v' })
    assert.deepEqual(JSON.parse(host.transform(target, host.cacheKey(target)).code.slice(3)), {
      path: '/project/a.ts',
      instrument: false,
      esm: false,
      dyn: false,
      tla: false,
      ns: false,
      root: fixture,
      cfg: 'fixture',
      tc: { k: 'v' },
    })
  })
})

describe('a recognised transformer is not loaded to key a file', () => {
  for (const [name, tool] of Object.entries(tools)) {
    test(`${name}: the key is Provino's own, with nothing loaded, and the first transform loads once`, async () => {
      const stats = { loads: 0 }
      const host = await createJestHost(config(tool.module, tool.options), { stats })
      const key = host.cacheKey(request(testFile, source))
      assert.ok((key ?? '').startsWith('provino-key-v1:'))
      assert.equal(host.cacheKey(request(testFile, source)), key)
      assert.equal(await host.cacheKeyAsync(request(testFile, source)), key)
      assert.equal(stats.loads, 0)
      const first = host.transform(request(testFile, source), key)
      assert.equal(stats.loads, 1)
      host.transform(request(testFile, source), key)
      assert.equal(stats.loads, 1)
      assert.equal(first.transformerCacheKey, key)
      assert.ok(first.code.includes("mock('./deps')"))
      assert.notEqual(host.cacheKey(request(testFile, `${source}\n`)), key)
    })
  }

  test('a transformer outside the recognised ones loads at once and keeps its own getCacheKey', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'provino-jest-host-')))
    temps.push(dir)
    writeFileSync(
      join(dir, 't.cjs'),
      "module.exports = { getCacheKey: (s, f) => 'own:' + s.length + f, process: (s) => ({ code: s }) }",
    )
    const target = request('/project/a.ts', 'const a = 1')
    const stats = { loads: 0 }
    const host = await createJestHost(config(join(dir, 't.cjs'), {}, {}, '\\.ts$'), { stats })
    assert.equal(stats.loads, 1)
    assert.equal(host.cacheKey(target), 'own:11/project/a.ts')
    assert.equal(await host.cacheKeyAsync(target), 'own:11/project/a.ts')
  })

  test('a recognised transformer whose input cannot be decided loads and asks its own key', async () => {
    const tool = tools['babel-jest']
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'provino-jest-host-')))
    temps.push(dir)
    writeFileSync(
      join(dir, 'babel.config.cjs'),
      'module.exports = (api) => { const mode = process.env[api.env()]; return { presets: [], comments: mode === undefined } }',
    )
    const stats = { loads: 0 }
    const host = await createJestHost(
      {
        ...config(tool.module, tool.options),
        config: { ...projectConfig(fixture), rootDir: dir, cwd: dir },
      },
      { stats },
    )
    const key = host.cacheKey(request(testFile, source))
    assert.ok(!(key ?? '').startsWith('provino-key-v1:'))
    assert.equal(stats.loads, 1)
  })

  test('a load that fails is reported on the file that needs it, with the same code', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'provino-jest-host-')))
    temps.push(dir)
    mkdirSync(join(dir, 'node_modules/ts-jest/dist'), { recursive: true })
    writeFileSync(
      join(dir, 'node_modules/ts-jest/package.json'),
      JSON.stringify({ name: 'ts-jest', version: '29.4.15' }),
    )
    writeFileSync(join(dir, 'node_modules/ts-jest/dist/index.js'), 'throw new Error("boom")')
    mkdirSync(join(dir, 'node_modules/typescript'), { recursive: true })
    writeFileSync(
      join(dir, 'node_modules/typescript/package.json'),
      JSON.stringify({ name: 'typescript', version: '5.9.3' }),
    )
    const host = await createJestHost({
      ...config(join(dir, 'node_modules/ts-jest/dist/index.js'), {}, {}, '\\.ts$'),
      config: { ...projectConfig(dir), cwd: dir },
    })
    const target = request(join(dir, 'a.ts'), 'const a = 1')
    const key = host.cacheKey(target)
    assert.ok((key ?? '').startsWith('provino-key-v1:'))
    assert.throws(() => host.transform(target, key), { code: 'TRANSFORM_TRANSFORMER_LOAD_FAILED' })
  })
})
