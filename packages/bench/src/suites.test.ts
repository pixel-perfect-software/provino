import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { transformCacheDir } from '@provino/orchestrator'
import { onTestFinished, test } from 'provino'
import { buildGraph, GRAPH, GRAPH_SIZE, simulate } from './generators/graph.ts'
import { BIG_RECORD_COUNT } from './generators/isolate-heavy.ts'
import type { Flavour, GeneratedFile } from './generators/render.ts'
import { code, scratch } from './internal/test-helpers.ts'
import {
  buildSuite,
  expandVariants,
  expectedTests,
  PACKAGE_DIR,
  parseSuiteName,
  planRunner,
  type SuiteSpec,
  toSubjectSpec,
  variantName,
  writeSuite,
} from './suites.ts'

function suite(name: string): SuiteSpec {
  return parseSuiteName(name)
}

// The read-only tests share one build of a suite, made in the first test that needs it. The
// determinism tests build twice on purpose.
const built = new Map<string, readonly GeneratedFile[]>()
function buildOnce(name: string): readonly GeneratedFile[] {
  let files = built.get(name)
  if (files === undefined) {
    files = buildSuite(suite(name))
    built.set(name, files)
  }
  return files
}

function file(files: readonly GeneratedFile[], path: string): string {
  const found = files.find((candidate) => candidate.path === path)
  assert.ok(found, `${path} was not generated`)
  return found.contents
}

function under(files: readonly GeneratedFile[], prefix: string): GeneratedFile[] {
  return files.filter((candidate) => candidate.path.startsWith(prefix))
}

function countMatches(text: string, pattern: RegExp): number {
  return [...text.matchAll(pattern)].length
}

// A test file is its header (imports and mocks), which differs by flavour, then the `describe`
// block, which must be the same bytes in both.
function body(source: string): string {
  return source.slice(source.indexOf('describe('))
}

test('suite names parse to a shape and an expected test count', () => {
  assert.deepEqual(suite('app-500'), { name: 'app-500', kind: 'app', files: 500, testsPerFile: 8 })
  assert.deepEqual(suite('mock-heavy-500'), {
    name: 'mock-heavy-500',
    kind: 'mock-heavy',
    files: 500,
    testsPerFile: 4,
  })
  assert.deepEqual(suite('isolate-heavy'), {
    name: 'isolate-heavy',
    kind: 'isolate-heavy',
    files: 30,
    testsPerFile: 3,
  })
  assert.deepEqual(suite('jsdom-5'), { name: 'jsdom-5', kind: 'jsdom', files: 5, testsPerFile: 6 })
  assert.equal(suite('jsdom-9999').files, 9999)
  assert.equal(expectedTests(suite('jsdom-500')), 3000)
  assert.equal(expectedTests(suite('app-500')), 4000)
  assert.equal(expectedTests(suite('mock-heavy-500')), 2000)
  assert.equal(expectedTests(suite('isolate-heavy')), 90)
  assert.equal(suite('app-9999').files, 9999)
  assert.equal(suite('mock-heavy-9999').files, 9999)
})

test('names that are not a suite are rejected with a stable code', () => {
  for (const name of [
    '',
    'app',
    'app-',
    'app-0',
    'app-05',
    'app-10000',
    'mock-heavy-10000',
    'app-1.5',
    'app--1',
    'App-5',
    'mock-heavy',
    'isolate-heavy-3',
    'jsdom',
    'jsdom-0',
    'jsdom-10000',
    'app-5 ',
  ]) {
    assert.throws(() => parseSuiteName(name), code('BENCH_UNKNOWN_SUITE'), JSON.stringify(name))
  }
})

test('generation is deterministic: building twice gives identical bytes', () => {
  for (const name of ['app-3', 'mock-heavy-3', 'isolate-heavy']) {
    const first = buildSuite(suite(name))
    const second = buildSuite(suite(name))
    assert.equal(first.length, second.length)
    for (const [index, generated] of first.entries()) {
      assert.equal(generated.path, second[index]?.path)
      assert.ok(
        generated.contents === second[index]?.contents,
        `${name}: ${generated.path} differs`,
      )
    }
  }
})

test('jsdom-N is deterministic, is the same bodies in all three trees, and runs in jsdom at one origin', () => {
  const files = buildOnce('jsdom-3')
  const again = buildSuite(suite('jsdom-3'))
  assert.deepEqual(files, again)
  const trees = { jest: 'cjs', vitest: 'esm', native: 'native' }
  const tests = Object.keys(trees).map((tree) => under(files, `${tree}/tests/`))
  for (const tree of tests) assert.equal(tree.length, 3)
  for (const [index, jestTest] of (tests[0] ?? []).entries()) {
    for (const other of [tests[1], tests[2]]) {
      assert.ok(body(jestTest.contents) === body(other?.[index]?.contents ?? ''), jestTest.path)
    }
    assert.equal(countMatches(body(jestTest.contents), /^ {2}test\(/gm), 6)
    assert.match(jestTest.contents, /require\('@testing-library\/dom'\)/)
  }
  for (const dir of Object.keys(trees)) {
    assert.equal(under(files, `${dir}/src/widgets/`).length, 12)
  }
  assert.match(
    file(files, 'native/tests/jsdom-0000.test.js'),
    /^import \{ afterEach, describe, expect, test \} from 'provino'/,
  )
  assert.match(
    file(files, 'vitest/tests/jsdom-0000.test.js'),
    /^import \{ fireEvent, screen, within \} from '@testing-library\/dom'/m,
  )

  const jestConfig = JSON.parse(file(files, 'jest/jest.config.json'))
  assert.equal(jestConfig.testEnvironment, 'jsdom')
  assert.deepEqual(jestConfig.testEnvironmentOptions, { url: 'http://localhost/' })
  assert.match(file(files, 'jest/provino.config.mjs'), /^ {2}environment: 'jsdom',$/m)
  assert.match(file(files, 'jest/provino.none.config.mjs'), /^ {2}environment: 'jsdom',$/m)
  assert.equal(
    file(files, 'native/provino.config.ts'),
    [
      'export default {',
      "  isolation: 'registry',",
      "  environment: 'jsdom',",
      "  environmentOptions: { url: 'http://localhost/' },",
      "  include: ['tests/**/*.test.js'],",
      "  setupFiles: ['./setup.js'],",
      '}',
      '',
    ].join('\n'),
  )
  assert.match(file(files, 'vitest/vitest.config.ts'), /environment: 'jsdom'/)
  assert.match(
    file(files, 'vitest/vitest.config.ts'),
    /^ {4}environmentOptions: \{ jsdom: \{ url: 'http:\/\/localhost\/' \} \},$/m,
  )
  const plain = buildOnce('app-2')
  assert.equal(JSON.parse(file(plain, 'jest/jest.config.json')).testEnvironmentOptions, undefined)
  assert.doesNotMatch(file(plain, 'native/provino.config.ts'), /environment/)
  assert.doesNotMatch(file(plain, 'vitest/vitest.config.ts'), /environmentOptions/)
})

test('writing a suite twice leaves every file untouched the second time', async (t) => {
  const root = await scratch(t, 'bench-suite-')
  const spec = suite('app-3')
  const first = await writeSuite(spec, root)
  assert.equal(first.unchanged, 0)
  assert.equal(first.removed, 0)
  const probe = join(root, 'app-3', 'jest', 'tests', 'app-0001.test.js')
  const before = await stat(probe)
  const bytes = await readFile(probe)
  const second = await writeSuite(spec, root)
  assert.equal(second.written, 0)
  assert.equal(second.removed, 0)
  assert.equal(second.unchanged, first.written)
  assert.equal((await stat(probe)).mtimeMs, before.mtimeMs)
  assert.ok((await readFile(probe)).equals(bytes))
})

test('regenerating repairs edited files, removes stale ones, and leaves .cache alone', async (t) => {
  const root = await scratch(t, 'bench-suite-')
  const spec = suite('app-3')
  await writeSuite(spec, root)
  const dir = join(root, 'app-3')
  const edited = join(dir, 'vitest', 'tests', 'app-0000.test.js')
  const original = await readFile(edited, 'utf8')
  await writeFile(edited, 'broken\n')
  const stale = join(dir, 'jest', 'tests', 'app-0099.test.js')
  await writeFile(stale, 'stale\n')
  await mkdir(join(dir, '.cache', 'jest'), { recursive: true })
  await writeFile(join(dir, '.cache', 'jest', 'entry'), 'cached\n')
  const old = new Date('2020-01-01T00:00:00Z')
  await utimes(join(dir, 'jest', 'setup.js'), old, old)

  const summary = await writeSuite(spec, root)
  assert.equal(summary.written, 1)
  assert.equal(summary.removed, 1)
  assert.equal(await readFile(edited, 'utf8'), original)
  assert.equal(existsSync(stale), false)
  assert.equal(await readFile(join(dir, '.cache', 'jest', 'entry'), 'utf8'), 'cached\n')
  assert.equal((await stat(join(dir, 'jest', 'setup.js'))).mtime.getTime(), old.getTime())
})

test('regenerating keeps anything under a node_modules directory, such as Provino’s results cache', async (t) => {
  const root = await scratch(t, 'bench-suite-')
  const spec = suite('app-3')
  await writeSuite(spec, root)
  const jest = join(root, 'app-3', 'jest')
  const cache = join(jest, 'node_modules', '.cache', 'provino', 'results.json')
  await mkdir(join(jest, 'node_modules', '.cache', 'provino'), { recursive: true })
  await writeFile(cache, '{}\n')
  const summary = await writeSuite(spec, root)
  assert.equal(summary.removed, 0)
  assert.equal(await readFile(cache, 'utf8'), '{}\n')

  const stale = join(jest, 'tests', 'app-0099.test.js')
  await writeFile(stale, 'stale\n')
  assert.equal((await writeSuite(spec, root)).removed, 1)
  assert.equal(existsSync(stale), false)
  assert.equal(await readFile(cache, 'utf8'), '{}\n')
})

test('the two flavours are one model: same files, same test bodies, different module syntax', () => {
  for (const name of ['app-3', 'mock-heavy-3', 'isolate-heavy']) {
    const files = buildOnce(name)
    const jestTests = under(files, 'jest/tests/')
    const vitestTests = under(files, 'vitest/tests/')
    assert.ok(jestTests.length > 0)
    assert.deepEqual(
      jestTests.map((f) => f.path.replace('jest/', '')),
      vitestTests.map((f) => f.path.replace('vitest/', '')),
    )
    for (const [index, test] of jestTests.entries()) {
      const twin = vitestTests[index]
      assert.ok(twin)
      assert.ok(body(test.contents) === body(twin.contents), `${test.path}: bodies differ`)
      assert.match(test.contents, /require\(/)
      assert.doesNotMatch(test.contents, /^import /m)
      assert.match(twin.contents, /^import /m)
      assert.doesNotMatch(twin.contents, /require\(/)
    }
    // the same source files exist in both trees, apart from the config
    const sources = (dir: string): string[] =>
      under(files, `${dir}/src/`).map((f) => f.path.slice(dir.length))
    assert.deepEqual(sources('jest'), sources('vitest'))
  }
})

test('every suite ships the configs, with Jest’s setup hook spelled setupFilesAfterEnv', () => {
  const files = buildOnce('app-2')
  const jestConfig = JSON.parse(file(files, 'jest/jest.config.json'))
  assert.equal(jestConfig.testEnvironment, 'node')
  assert.deepEqual(jestConfig.setupFilesAfterEnv, ['<rootDir>/setup.js'])
  assert.equal(jestConfig.cacheDirectory, '<rootDir>/../.cache/jest')
  assert.equal('setupFilesAfterEach' in jestConfig, false)
  const vitestConfig = file(files, 'vitest/vitest.config.ts')
  assert.match(vitestConfig, /^export default \{/)
  assert.match(vitestConfig, /globals: true/)
  assert.match(vitestConfig, /setupFiles: \['\.\/setup\.js'\]/)
  assert.match(vitestConfig, /cacheDir: '\.\.\/\.cache\/vite'/)
  assert.doesNotMatch(vitestConfig, /import /)
  assert.equal(
    file(files, 'jest/provino.config.mjs'),
    [
      'export default {',
      "  dialect: 'jest',",
      "  isolation: 'registry',",
      "  include: ['tests/**/*.test.js'],",
      "  setupFiles: ['./setup.js'],",
      '}',
      '',
    ].join('\n'),
  )
  // The no-isolation config is the same file with the other tier (the kill-check's registry/none).
  assert.equal(
    file(files, 'jest/provino.none.config.mjs'),
    file(files, 'jest/provino.config.mjs').replace("isolation: 'registry'", "isolation: 'none'"),
  )
  assert.match(file(files, 'jest/provino.none.config.mjs'), /isolation: 'none'/)
  // The realm config (a measured tier) is the Jest tree's only; the native tree has none.
  assert.equal(
    file(files, 'jest/provino.realm.config.mjs'),
    file(files, 'jest/provino.config.mjs').replace("isolation: 'registry'", "isolation: 'realm'"),
  )
  assert.equal(
    files.some((generated) => generated.path === 'native/provino.realm.config.ts'),
    false,
  )
  assert.equal(
    files.some(
      (generated) => generated.path.startsWith('vitest/') && /provino/.test(generated.path),
    ),
    false,
  )
  assert.equal(
    files.some((generated) => generated.path === 'jest/provino.config.ts'),
    false,
  )
  assert.equal(JSON.parse(file(files, 'jest/package.json')).type, 'commonjs')
  assert.equal(JSON.parse(file(files, 'vitest/package.json')).type, 'module')
  assert.equal(file(files, 'jest/setup.js'), file(files, 'vitest/setup.js'))
  assert.match(file(files, 'jest/setup.js'), /expect\.extend\(\{\n {2}toBeWithinRange/)
})

test('every kind of suite ships a Provino config that says what its jest.config.json says', () => {
  for (const name of ['app-2', 'mock-heavy-2', 'isolate-heavy']) {
    const files = buildOnce(name)
    const jestConfig = JSON.parse(file(files, 'jest/jest.config.json'))
    const strip = (path: string): string => path.replace('<rootDir>/', './')
    const include = jestConfig.testMatch.map((pattern: string) => pattern.replace('<rootDir>/', ''))
    const setupFiles = jestConfig.setupFilesAfterEnv.map(strip)
    assert.equal(
      file(files, 'jest/provino.config.mjs'),
      `export default {\n  dialect: 'jest',\n  isolation: 'registry',\n  include: ${JSON.stringify(include).replaceAll('"', "'")},\n  setupFiles: ${JSON.stringify(setupFiles).replaceAll('"', "'")},\n}\n`,
      name,
    )
    assert.equal(
      file(files, 'jest/provino.none.config.mjs'),
      file(files, 'jest/provino.config.mjs').replace("'registry'", "'none'"),
      name,
    )
    // the config is generated into .suites/, never committed: nothing but TypeScript is in the repo
    assert.equal(
      files.some(
        (generated) =>
          generated.path.endsWith('provino.config.ts') && !generated.path.startsWith('native/'),
      ),
      false,
    )
  }
})

test('app-N has N files of exactly 8 tests, over a 24-module graph', () => {
  const files = buildOnce('app-3')
  for (const flavour of ['jest', 'vitest']) {
    const tests = under(files, `${flavour}/tests/`)
    assert.equal(tests.length, 3)
    for (const generated of tests) {
      assert.equal(countMatches(generated.contents, /^\s+test\(/gm), 8, generated.path)
    }
    assert.equal(under(files, `${flavour}/src/graph/`).length, 24)
  }
  assert.equal(file(files, 'jest/tests/app-0000.test.js').includes('toBeWithinRange('), true)
})

test('mock-heavy-N mocks 3 graph modules per file with factories, using each flavour’s API', () => {
  const files = buildOnce('mock-heavy-3')
  const mockFactory = (tool: string): RegExp =>
    new RegExp(
      `^${tool}\\.mock\\('\\.\\./src/graph/(m\\d\\d)\\.js', \\(\\) => \\(\\{ name: '\\1', compute: ${tool}\\.fn\\(\\(\\) => \\d+\\) \\}\\)\\)$`,
      'gm',
    )
  for (const [flavour, tool] of [
    ['jest', 'jest'],
    ['vitest', 'vi'],
  ] as const) {
    const tests = under(files, `${flavour}/tests/`)
    assert.equal(tests.length, 3)
    for (const generated of tests) {
      assert.equal(countMatches(generated.contents, mockFactory(tool)), 3, generated.path)
      assert.equal(countMatches(generated.contents, new RegExp(`${tool}\\.mock\\(`, 'g')), 3)
      assert.equal(countMatches(generated.contents, /^\s+test\(/gm), 4)
      assert.doesNotMatch(generated.contents, /automock|importActual|requireActual/)
    }
    assert.equal(under(files, `${flavour}/src/consumers/`).length, 8)
  }
})

test('a mock-heavy mock is never a direct import of its consumer, so it applies transitively', () => {
  const files = buildOnce('mock-heavy-8')
  for (const generated of under(files, 'jest/tests/')) {
    const consumer = /src\/consumers\/(c\d)\.js/.exec(generated.contents)?.[1]
    assert.ok(consumer)
    const consumerSource = file(files, `jest/src/consumers/${consumer}.js`)
    const mocked = [
      ...generated.contents.matchAll(/^jest\.mock\('\.\.\/src\/graph\/(m\d\d)\.js'/gm),
    ]
    assert.equal(mocked.length, 3)
    for (const match of mocked) assert.ok(!consumerSource.includes(`${match[1]}.js`))
  }
})

test('isolate-heavy has 30 files that each import one module of about 2 MB', () => {
  const files = buildOnce('isolate-heavy')
  for (const flavour of ['jest', 'vitest']) {
    const tests = under(files, `${flavour}/tests/`)
    assert.equal(tests.length, 30)
    for (const generated of tests) {
      assert.equal(countMatches(generated.contents, /^\s+test\(/gm), 3)
      assert.equal(countMatches(generated.contents, /\.\.\/src\/big\.js/g), 1)
    }
    const bytes = Buffer.byteLength(file(files, `${flavour}/src/big.js`))
    assert.ok(bytes > 1_900_000 && bytes < 2_200_000, `big module is ${bytes} bytes`)
  }
  assert.equal(countMatches(file(files, 'jest/src/big.js'), /^ {2}\{ id: /gm), BIG_RECORD_COUNT)
})

test('the generated graph computes what the model says, in both flavours and any timezone', async (t) => {
  // The suite is written under a temp dir with a node_modules symlink to this package's, so the
  // generated modules can resolve zod, date-fns and lodash. Only the modules are loaded here;
  // no test runner starts.
  const root = await scratch(t, 'bench-suite-')
  await symlink(join(PACKAGE_DIR, 'node_modules'), join(root, 'node_modules'))
  const spec = suite('app-2')
  await writeSuite(spec, join(root, 'suites'))
  const dir = join(root, 'suites', 'app-2')

  const cjs = createRequire(join(dir, 'jest', 'package.json'))
  const loaded: Record<
    Flavour,
    (name: string) => Promise<{ compute(n: number, memo?: Map<string, number>): number }>
  > = {
    cjs: async (name) => cjs(`./src/graph/${name}.js`),
    esm: async (name) =>
      import(pathToFileURL(join(dir, 'vitest', 'src', 'graph', `${name}.js`)).href),
    native: async (name) =>
      import(pathToFileURL(join(dir, 'native', 'src', 'graph', `${name}.js`)).href),
  }
  const originalTz = process.env.TZ
  onTestFinished(() => {
    if (originalTz === undefined) delete process.env.TZ
    else process.env.TZ = originalTz
  })
  for (const tz of ['UTC', 'Pacific/Auckland', 'America/Los_Angeles']) {
    process.env.TZ = tz
    for (const flavour of ['cjs', 'esm', 'native'] as const) {
      for (const node of GRAPH) {
        const module = await loaded[flavour](node.name)
        for (const n of [0, 1, 7, 40]) {
          const memo = new Map<string, number>()
          const expected = simulate([node.index], n)
          assert.equal(
            module.compute(n, memo),
            expected.total,
            `${flavour} ${node.name} n=${n} ${tz}`,
          )
          assert.equal(memo.size, expected.visited)
        }
      }
    }
  }
})

test('the graph has 24 modules, each depending only on lower ones, built from all three libraries', () => {
  assert.equal(GRAPH.length, GRAPH_SIZE)
  assert.equal(GRAPH_SIZE, 24)
  assert.deepEqual(buildGraph(), GRAPH)
  assert.deepEqual(new Set(GRAPH.map((node) => node.kind)), new Set(['zod', 'date', 'collection']))
  for (const node of GRAPH) {
    assert.ok(
      node.deps.every((dep) => dep < node.index),
      `${node.name} depends on a higher module`,
    )
    if (node.index > 0) assert.ok(node.deps.includes(node.index - 1))
    assert.ok(node.weight >= 1 && node.weight <= 9)
  }
  // every module reaches all the ones below it, so the top one runs all 24
  assert.equal(simulate([23], 1).visited, 24)
  // a mock cuts off what is only reachable through it
  const mocked = simulate([23], 1, new Map([[22, 5]]))
  assert.ok(mocked.visited < 24)
  assert.ok((mocked.calls.get(22) ?? 0) > 0)
  assert.equal(simulate([0], 4).total, (GRAPH[0]?.weight ?? 0) * 4)
})

test('the runner plans carry the commands, caches and compile-cache env from the brief', () => {
  const spec = suite('app-5')
  const jest = planRunner(spec, 'jest')
  assert.equal(jest.argv[0], process.execPath)
  assert.ok(jest.argv[1]?.endsWith('jest.js'))
  assert.deepEqual(jest.argv.slice(2), ['--ci', '--config', 'jest.config.json'])
  assert.ok(jest.cwd.endsWith('/.suites/app-5/jest'))
  assert.ok(jest.env.NODE_COMPILE_CACHE?.endsWith('/.suites/app-5/.cache/node-jest'))
  assert.deepEqual(
    jest.caches.map((cache) => [cache.kind, cache.path.split('.suites/app-5/')[1]]),
    [
      ['jest', '.cache/jest'],
      ['node-compile', '.cache/node-jest'],
    ],
  )
  assert.equal(
    jest.command,
    'cd packages/bench/.suites/app-5/jest && NODE_COMPILE_CACHE=../.cache/node-jest node ../../../node_modules/jest/bin/jest.js --ci --config jest.config.json',
  )
  assert.equal(jest.configPath, 'packages/bench/.suites/app-5/jest/jest.config.json')

  const vitest = planRunner(spec, 'vitest', { extraArgs: ['--reporter=json'] })
  assert.ok(vitest.cwd.endsWith('/.suites/app-5/vitest'))
  assert.deepEqual(vitest.argv.slice(2), ['run', '--config', 'vitest.config.ts', '--reporter=json'])
  assert.deepEqual(
    vitest.caches.map((cache) => cache.kind),
    ['vite', 'node-compile'],
  )
  assert.ok(vitest.env.NODE_COMPILE_CACHE?.endsWith('/.cache/node-vitest'))
})

test('the provino-vitest plan runs provino vitest run from source on the Vitest tree', () => {
  const plan = planRunner(suite('app-5'), 'provino-vitest', { extraArgs: ['--reporter=json'] })
  assert.equal(plan.argv[0], process.execPath)
  assert.equal(plan.argv[1], '--conditions=provino-source')
  assert.ok(plan.argv[2]?.endsWith('/packages/provino/src/cli.ts'), plan.argv[2])
  assert.deepEqual(plan.argv.slice(3), [
    'vitest',
    'run',
    '--config',
    'vitest.config.ts',
    '--reporter=json',
  ])
  assert.ok(plan.cwd.endsWith('/.suites/app-5/vitest'))
  assert.equal(plan.configPath, 'packages/bench/.suites/app-5/vitest/vitest.config.ts')
  assert.equal(plan.isolation, 'runner-default')
  assert.deepEqual(
    plan.caches.map((cache) => [cache.kind, cache.path.split('.suites/app-5/')[1]]),
    [
      ['provino', 'vitest/node_modules/.cache/provino'],
      ['node-compile', '.cache/node-provino-vitest'],
    ],
  )
  assert.equal(
    plan.command,
    'cd packages/bench/.suites/app-5/vitest && NODE_COMPILE_CACHE=../.cache/node-provino-vitest node --conditions=provino-source ../../../node_modules/provino/src/cli.ts vitest run --config vitest.config.ts --reporter=json',
  )
  assert.equal(toSubjectSpec(plan).subject.runner, 'provino:vitest')
})

test('the provino plan runs the bin from source on the Jest tree, with its results cache under it', () => {
  const plan = planRunner(suite('app-5'), 'provino', {
    extraArgs: ['--reporter', 'normalized-json', '--no-cache'],
  })
  assert.equal(plan.argv[0], process.execPath)
  assert.equal(plan.argv[1], '--conditions=provino-source')
  assert.ok(plan.argv[2]?.endsWith('/packages/provino/src/cli.ts'), plan.argv[2])
  assert.deepEqual(plan.argv.slice(3), [
    'run',
    '--config',
    'provino.config.mjs',
    '--reporter',
    'normalized-json',
    '--no-cache',
  ])
  // it shares the Jest tree, so its config sits next to jest.config.json
  assert.ok(plan.cwd.endsWith('/.suites/app-5/jest'))
  assert.equal(plan.configPath, 'packages/bench/.suites/app-5/jest/provino.config.mjs')
  assert.deepEqual(
    plan.caches.map((cache) => [cache.kind, cache.path.split('.suites/app-5/')[1]]),
    [
      ['provino', 'jest/node_modules/.cache/provino'],
      ['node-compile', '.cache/node-provino'],
    ],
  )
  // T3.6: the transform cache is under the results cache's directory, which is in `caches`, so a
  // cold run deletes it and cold runs stay cold.
  const provinoCache = plan.caches.find((cache) => cache.kind === 'provino')
  assert.ok(provinoCache !== undefined)
  assert.equal(transformCacheDir(plan.cwd), join(provinoCache.path, 't'))
  assert.equal(
    plan.command,
    'cd packages/bench/.suites/app-5/jest && NODE_COMPILE_CACHE=../.cache/node-provino node --conditions=provino-source ../../../node_modules/provino/src/cli.ts run --config provino.config.mjs --reporter normalized-json --no-cache',
  )
  assert.equal(
    plan.version,
    JSON.parse(readFileSync(join(PACKAGE_DIR, '../provino/package.json'), 'utf8')).version,
  )
})

test('the provino plan is at registry by default, and none picks the other config on the same tree and caches', () => {
  const registry = planRunner(suite('app-5'), 'provino')
  const none = planRunner(suite('app-5'), 'provino', { isolation: 'none' })
  assert.equal(registry.isolation, 'registry')
  assert.equal(none.isolation, 'none')
  assert.deepEqual(registry.argv.slice(3), ['run', '--config', 'provino.config.mjs'])
  assert.deepEqual(none.argv.slice(3), ['run', '--config', 'provino.none.config.mjs'])
  assert.equal(none.configPath, 'packages/bench/.suites/app-5/jest/provino.none.config.mjs')
  assert.match(none.command, /--config provino\.none\.config\.mjs$/)
  assert.equal(none.cwd, registry.cwd)
  assert.deepEqual(none.caches, registry.caches)
  // the results cache is kept in a timed run: only the check asks for --no-cache
  assert.ok(!registry.argv.includes('--no-cache'))
})

test('provino plans realm from its own config; provino-native has no realm tier', () => {
  const realm = planRunner(suite('app-5'), 'provino', { isolation: 'realm' })
  assert.equal(realm.isolation, 'realm')
  assert.deepEqual(realm.argv.slice(3), ['run', '--config', 'provino.realm.config.mjs'])
  assert.equal(toSubjectSpec(realm).subject.isolation, 'realm')
  assert.throws(
    () => planRunner(suite('app-5'), 'provino-native', { isolation: 'realm' }),
    code('BENCH_USAGE'),
  )
})

test("a jsdom suite plans provino at realm through provino jest on the tree's Jest config", () => {
  const realm = planRunner(suite('jsdom-5'), 'provino', { isolation: 'realm' })
  assert.equal(realm.via, 'jest')
  assert.deepEqual(realm.argv.slice(3), ['jest', '--ci', '--config', 'jest.config.json'])
  assert.equal(realm.configPath, 'packages/bench/.suites/jsdom-5/jest/jest.config.json')
  assert.equal(realm.isolation, 'realm')
  // `provino jest` keeps its caches under the Jest config's cacheDirectory, which a cold run clears
  const dir = join(realm.cwd, '..')
  assert.deepEqual(
    realm.caches.map((cache) => ({ kind: cache.kind, path: cache.path })),
    [
      { kind: 'provino', path: join(dir, '.cache', 'jest', 'provino') },
      { kind: 'node-compile', path: join(dir, '.cache', 'node-provino') },
    ],
  )
  const threads = planRunner(suite('jsdom-5'), 'provino', { isolation: 'realm', pool: 'threads' })
  assert.deepEqual(threads.argv.slice(3), [
    'jest',
    '--ci',
    '--config',
    'jest.config.json',
    '--workerThreads',
  ])
  // every other leg stays on `provino run`: node suites at realm, jsdom at the worker tiers
  for (const [name, isolation] of [
    ['app-5', 'realm'],
    ['jsdom-5', 'registry'],
    ['jsdom-5', 'none'],
  ] as const) {
    const plan = planRunner(suite(name), 'provino', { isolation })
    assert.equal(plan.via, 'run')
    assert.equal(plan.argv[3], 'run')
  }
})

test('jest and vitest ignore the isolation option and run at their defaults', () => {
  for (const runner of ['jest', 'vitest'] as const) {
    const plain = planRunner(suite('app-5'), runner)
    const asked = planRunner(suite('app-5'), runner, { isolation: 'none' })
    assert.equal(plain.isolation, 'runner-default')
    assert.deepEqual(asked, plain)
  }
})

test('every plan is a bench subject: jest and vitest at their defaults, provino as provino:jest at its tier', () => {
  const jest = toSubjectSpec(planRunner(suite('app-5'), 'jest')).subject
  assert.equal(jest.runner, 'jest')
  assert.equal(jest.isolation, 'runner-default')
  assert.equal(toSubjectSpec(planRunner(suite('app-5'), 'vitest')).subject.runner, 'vitest')
  for (const isolation of ['registry', 'none'] as const) {
    const spec = toSubjectSpec(planRunner(suite('app-5'), 'provino', { isolation }))
    assert.equal(spec.subject.runner, 'provino:jest')
    assert.equal(spec.subject.isolation, isolation)
    assert.ok(
      spec.subject.configPath?.endsWith(
        isolation === 'none' ? 'provino.none.config.mjs' : 'provino.config.mjs',
      ),
    )
    assert.ok(spec.argv.includes('--conditions=provino-source'))
    assert.deepEqual(
      spec.caches.map((cache) => cache.kind),
      ['provino', 'node-compile'],
    )
  }
})

test('runners resolve to real bin scripts, not .bin shims', () => {
  for (const runner of ['jest', 'vitest'] as const) {
    const plan = planRunner(suite('app-1'), runner)
    const bin = plan.argv[1] ?? ''
    assert.match(plan.version, /^\d+\.\d+\.\d+/)
    assert.ok(existsSync(bin), bin)
    assert.ok(!bin.includes('/.bin/'))
  }
  assert.equal(planRunner(suite('app-1'), 'jest').version, '30.5.2')
  assert.equal(planRunner(suite('app-1'), 'vitest').version, '5.0.5')
})

test('a plan follows the paths it is given', () => {
  const paths = { repoRoot: '/r/repo', suitesRoot: '/r/repo/out/suites', resultsDir: '/r/results' }
  const plan = planRunner(suite('app-5'), 'vitest', { paths })
  assert.equal(plan.cwd, '/r/repo/out/suites/app-5/vitest')
  assert.equal(plan.configPath, 'out/suites/app-5/vitest/vitest.config.ts')
  assert.ok(plan.command.startsWith('cd out/suites/app-5/vitest && '))
  assert.deepEqual(
    plan.caches.map((cache) => cache.path),
    ['/r/repo/out/suites/app-5/.cache/vite', '/r/repo/out/suites/app-5/.cache/node-vitest'],
  )
})

test('a planned runner becomes a subject at the runner default isolation', () => {
  const plan = planRunner(suite('app-5'), 'jest')
  const spec = toSubjectSpec(plan)
  assert.deepEqual(spec.subject, {
    runner: 'jest',
    version: plan.version,
    isolation: 'runner-default',
    command: plan.command,
    configPath: plan.configPath,
  })
  assert.equal(spec.argv, plan.argv)
  assert.equal(spec.cwd, plan.cwd)
  assert.equal(spec.caches, plan.caches)
})

test('the native tree has the Jest tree’s test names and bodies, with Provino’s API imported', () => {
  for (const name of ['app-3', 'mock-heavy-3', 'isolate-heavy']) {
    const files = buildOnce(name)
    const jestTests = under(files, 'jest/tests/')
    const nativeTests = under(files, 'native/tests/')
    assert.ok(jestTests.length > 0)
    assert.deepEqual(
      nativeTests.map((f) => f.path.replace('native/', '')),
      jestTests.map((f) => f.path.replace('jest/', '')),
    )
    for (const [index, test] of jestTests.entries()) {
      const twin = nativeTests[index]
      assert.ok(twin)
      assert.ok(body(test.contents) === body(twin.contents), `${test.path}: bodies differ`)
      assert.match(twin.contents, /^import \{[^}]*\} from 'provino'$/m)
      assert.equal(countMatches(twin.contents, /from 'provino'/g), 1)
      assert.doesNotMatch(twin.contents, /\b(jest|vi)\./)
      assert.doesNotMatch(twin.contents, /require\(/)
    }
    const sources = (dir: string): string[] =>
      under(files, `${dir}/src/`).map((f) => f.path.slice(dir.length))
    assert.deepEqual(sources('native'), sources('jest'))
  }
})

test('the native tree ships a plain-object config per tier, a module package and a setup that imports its API', () => {
  const files = buildOnce('app-2')
  assert.equal(
    file(files, 'native/provino.config.ts'),
    [
      'export default {',
      "  isolation: 'registry',",
      "  include: ['tests/**/*.test.js'],",
      "  setupFiles: ['./setup.js'],",
      '}',
      '',
    ].join('\n'),
  )
  assert.equal(
    file(files, 'native/provino.none.config.ts'),
    file(files, 'native/provino.config.ts').replace("'registry'", "'none'"),
  )
  assert.doesNotMatch(file(files, 'native/provino.config.ts'), /import /)
  assert.equal(JSON.parse(file(files, 'native/package.json')).type, 'module')
  const setup = file(files, 'native/setup.js')
  assert.ok(setup.startsWith("import { afterEach, beforeEach, expect } from 'provino'\n"))
  assert.equal(setup.slice(setup.indexOf('\n') + 1), file(files, 'jest/setup.js'))
})

test('a native mock-heavy file hoists three mock(...) lines above its other imports, none in its consumer', () => {
  const files = buildOnce('mock-heavy-3')
  for (const generated of under(files, 'native/tests/')) {
    const lines = generated.contents.split('\n')
    assert.equal(lines[0], "import { describe, expect, fn, mock, test } from 'provino'")
    const mocks = lines.flatMap((line, at) => (line.startsWith('mock(') ? [at] : []))
    assert.equal(mocks.length, 3, generated.path)
    const firstImport = lines.findIndex((line, at) => at > 0 && line.startsWith('import '))
    assert.ok(
      mocks.every((at) => at < firstImport),
      generated.path,
    )
    assert.match(
      lines[mocks[0] ?? 0] ?? '',
      /^mock\('\.\.\/src\/graph\/m\d\d\.js', \(\) => \(\{ name: 'm\d\d', compute: fn\(\(\) => \d+\) \}\)\)$/,
    )
  }
  for (const consumer of under(files, 'native/src/consumers/')) {
    assert.doesNotMatch(consumer.contents, /mock\(|from 'provino'/)
  }
})

test('the provino-native plan runs the bin from source on the native tree, its caches inside the listed one', () => {
  const plan = planRunner(suite('app-5'), 'provino-native', { extraArgs: ['--no-cache'] })
  assert.equal(plan.argv[1], '--conditions=provino-source')
  assert.ok(plan.argv[2]?.endsWith('/packages/provino/src/cli.ts'), plan.argv[2])
  assert.deepEqual(plan.argv.slice(3), ['run', '--config', 'provino.config.ts', '--no-cache'])
  assert.ok(plan.cwd.endsWith('/.suites/app-5/native'))
  assert.equal(plan.configPath, 'packages/bench/.suites/app-5/native/provino.config.ts')
  assert.equal(plan.isolation, 'registry')
  assert.equal(plan.bin, 'source')
  assert.deepEqual(
    plan.caches.map((cache) => [cache.kind, cache.path.split('.suites/app-5/')[1]]),
    [
      ['provino', 'native/node_modules/.cache/provino'],
      ['node-compile', '.cache/node-provino-native'],
    ],
  )
  const provinoCache = plan.caches.find((cache) => cache.kind === 'provino')
  assert.ok(provinoCache !== undefined)
  assert.equal(transformCacheDir(plan.cwd), join(provinoCache.path, 't'))
  assert.equal(
    plan.command,
    'cd packages/bench/.suites/app-5/native && NODE_COMPILE_CACHE=../.cache/node-provino-native node --conditions=provino-source ../../../node_modules/provino/src/cli.ts run --config provino.config.ts --no-cache',
  )
  assert.equal(toSubjectSpec(plan).subject.runner, 'provino:native')
  const none = planRunner(suite('app-5'), 'provino-native', { isolation: 'none' })
  assert.equal(none.isolation, 'none')
  assert.deepEqual(none.argv.slice(3), ['run', '--config', 'provino.none.config.ts'])
  assert.deepEqual(none.caches, plan.caches)
})

test('bin built drops the source condition and runs dist/cli.js; a package with no dist is BENCH_RUNNER_NOT_BUILT', async (t) => {
  const root = await scratch(t, 'bench-bin-')
  const dist = join(root, 'provino', 'dist')
  await mkdir(dist, { recursive: true })
  await writeFile(join(dist, 'cli.js'), '')
  const resolvePackage = (): { version: string; bin: string; binInPackage: string } => ({
    version: '9.9.9',
    bin: join(root, 'provino', 'src', 'cli.ts'),
    binInPackage: join('src', 'cli.ts'),
  })
  for (const runner of ['provino', 'provino-native'] as const) {
    const plan = planRunner(suite('app-5'), runner, { bin: 'built', resolvePackage })
    assert.equal(plan.bin, 'built')
    assert.equal(plan.argv[1], join(dist, 'cli.js'))
    assert.ok(!plan.argv.includes('--conditions=provino-source'))
    assert.match(plan.command, /node \S+\/dist\/cli\.js run --config /)
  }
  // jest and vitest have no other bin
  assert.equal(planRunner(suite('app-5'), 'jest', { bin: 'built' }).bin, 'source')
  await rm(dist, { recursive: true })
  assert.throws(
    () => planRunner(suite('app-5'), 'provino-native', { bin: 'built', resolvePackage }),
    code('BENCH_RUNNER_NOT_BUILT'),
  )
})

test('--pool adds the pool to a Provino plan and its subject id, and Jest ignores it', () => {
  const plain = planRunner(suite('app-5'), 'provino-native')
  const threads = planRunner(suite('app-5'), 'provino-native', {
    isolation: 'none',
    pool: 'threads',
  })
  assert.equal(plain.pool, undefined)
  assert.equal(toSubjectSpec(plain).subject.runner, 'provino:native')
  assert.deepEqual(threads.argv.slice(3), [
    'run',
    '--config',
    'provino.none.config.ts',
    '--pool',
    'threads',
  ])
  assert.match(threads.command, /--config provino\.none\.config\.ts --pool threads$/)
  const subject = toSubjectSpec(threads).subject
  assert.equal(subject.runner, 'provino:native:threads')
  assert.equal(subject.isolation, 'none')
  const jest = planRunner(suite('app-5'), 'jest', { pool: 'threads' })
  assert.equal(jest.pool, undefined)
  assert.ok(!jest.argv.includes('--pool'))
})

test('expandVariants multiplies only the Provino runners by the tiers and pools asked for', () => {
  assert.deepEqual(expandVariants(['jest', 'provino-native'], [], []), [
    { runner: 'jest' },
    { runner: 'provino-native' },
  ])
  assert.deepEqual(expandVariants(['jest', 'provino-native'], ['registry', 'none'], []), [
    { runner: 'jest' },
    { runner: 'provino-native', isolation: 'registry' },
    { runner: 'provino-native', isolation: 'none' },
  ])
  const both = expandVariants(['provino'], ['registry', 'none'], ['forks', 'threads'])
  assert.deepEqual(both.map(variantName), [
    'provino (registry, forks)',
    'provino (registry, threads)',
    'provino (none, forks)',
    'provino (none, threads)',
  ])
})
