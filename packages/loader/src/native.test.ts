// The native engine (`ModulePolicy.engine: 'native'`): Node's own `import()` loads a test file
// afresh for every file and keeps everything else in Node's cache for the worker, a function's text
// is the file's own, and what needs a module registry is refused.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createResolver } from '@provino/resolver'
import { afterAll, beforeAll, expect, test } from 'provino'
import { createNativeLoader } from './internal/native.ts'

// Made when the tests run, never when the file is imported (a listing imports it).
let root = ''
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-native-loader-')))
})
afterAll(() => {
  if (root !== '') rmSync(root, { recursive: true, force: true })
})

function project(): { readonly testFile: string; readonly setupFile: string } {
  writeFileSync(join(root, 'package.json'), '{ "type": "module" }\n')
  writeFileSync(
    join(root, 'setup.js'),
    'globalThis.__nativeSetupRuns = (globalThis.__nativeSetupRuns ?? 0) + 1\n',
  )
  writeFileSync(
    join(root, 'math.js'),
    'export let loads = 0\nloads += 1\nexport function add(a, b) { return a + b }\n',
  )
  const testFile = join(root, 'a.test.js')
  writeFileSync(
    testFile,
    "import { add, loads } from './math.js'\nexport const title = (() => add(1, 2)).toString()\nexport const mathLoads = loads\nexport const evaluatedAt = Symbol('evaluation')\n",
  )
  return { testFile, setupFile: join(root, 'setup.js') }
}

// In a plain Node process: under a test runner, this file's own `import()` would be the runner's.
const CHILD = `
import { createResolver } from '@provino/resolver'
import { createNativeLoader } from ${JSON.stringify(new URL('./internal/native.ts', import.meta.url).href)}
const [root, testFile, setupFile] = process.argv.slice(1)
const loader = createNativeLoader({ root, resolver: createResolver({ root, mappers: [], extensions: ['.js'] }) })
const load = async () => {
  const registry = loader.createFileRegistry(testFile, { tier: 'none' })
  await registry.import(setupFile)
  let evaluated = 0
  const namespace = await registry.import(testFile, undefined, () => { evaluated += 1 })
  registry.dispose()
  return { namespace, evaluated }
}
const first = await load()
const second = await load()
console.log(JSON.stringify({
  engine: loader.engine,
  evaluated: [first.evaluated, second.evaluated],
  freshTestFile: first.namespace.evaluatedAt !== second.namespace.evaluatedAt,
  mathLoads: second.namespace.mathLoads,
  setupRuns: globalThis.__nativeSetupRuns,
  title: first.namespace.title,
}))
`

test('a test file is imported again for every file; a setup file and its imports once per worker', () => {
  const { testFile, setupFile } = project()
  const child = spawnSync(
    process.execPath,
    // Node 22's type stripping warns that it is experimental: not the loader's output.
    [
      '--conditions=provino-source',
      '--disable-warning=ExperimentalWarning',
      '--input-type=module',
      '-e',
      CHILD,
      root,
      testFile,
      setupFile,
    ],
    { cwd: fileURLToPath(new URL('.', import.meta.url)), encoding: 'utf8' },
  )
  expect(child.stderr.replace(/^ERROR: failed to copy trust settings.*\n/gm, '')).toBe('')
  expect(JSON.parse(child.stdout)).toEqual({
    engine: 'native',
    evaluated: [1, 1],
    freshTestFile: true,
    mathLoads: 1,
    setupRuns: 1,
    // The file's own text: nothing rewrote the import.
    title: '() => add(1, 2)',
  })
})

test('what needs a module registry is refused with LOADER_NOT_IMPLEMENTED', async () => {
  const { testFile } = project()
  const loader = createNativeLoader({
    root,
    resolver: createResolver({ root, mappers: [], extensions: ['.js'] }),
  })
  const registry = loader.createFileRegistry(testFile, { tier: 'none' })
  const refused = { code: 'LOADER_NOT_IMPLEMENTED' }
  expect(() => registry.registerMock('./math.js', null, { kind: 'automock', spy: false })).toThrow(
    expect.objectContaining(refused),
  )
  expect(() => registry.resetModules()).toThrow(expect.objectContaining(refused))
  expect(() => registry.isolateModules(() => 1)).toThrow(expect.objectContaining(refused))
  expect(() => registry.requireActual('./math.js')).toThrow(expect.objectContaining(refused))
  await expect(registry.importActual('./math.js')).rejects.toMatchObject(refused)
  // Nothing to forget: the next load of a test file is a fresh URL anyway.
  expect(() => registry.invalidate(testFile)).not.toThrow()
  expect(registry.loadedModules()).toEqual([])
})
