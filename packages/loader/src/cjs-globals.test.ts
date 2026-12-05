// An ES module under `ModulePolicy.injectCjsGlobals` gets the CommonJS names its source uses:
// `require`, `module`, `__filename` and `__dirname`. A file that checks `require.main === module`
// (an entry point bundled to CommonJS) must load as an import, where the check is false.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { ModuleMockRegistry } from '@provino/types'
import { afterAll, test } from 'provino'
import { loaderOptionsFor } from './internal/test-support.ts'
import { createLoader } from './loader.ts'

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function setup(files: Readonly<Record<string, string>>, policy = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-cjs-globals-')))
  roots.push(root)
  for (const [path, content] of Object.entries({ 'a.test.ts': '', ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  const loader = createLoader(loaderOptionsFor(root, { policy }))
  return {
    root,
    registry: loader.createFileRegistry(join(root, 'a.test.ts'), { tier: 'registry' }),
  }
}

test('an ES module that checks require.main === module loads as an import', async () => {
  const { root, registry } = setup({
    'entry.ts':
      "export const ran: string[] = []\nexport const main = (): void => { ran.push('main') }\nif (require.main === module) main()\n",
  })
  const entry = await registry.import<{ ran: string[] }>(join(root, 'entry.ts'))
  assert.deepEqual(entry.ran, [])
})

test('module is an object with the file as its id and filename, empty exports and not loaded', async () => {
  const { root, registry } = setup({
    'shape.ts':
      'export const seen = { type: typeof module, id: module.id, filename: module.filename, exports: module.exports, loaded: module.loaded }\n',
  })
  const { seen } = await registry.import<{ seen: unknown }>(join(root, 'shape.ts'))
  const path = join(root, 'shape.ts')
  assert.deepEqual(seen, {
    type: 'object',
    id: path,
    filename: path,
    exports: {},
    loaded: false,
  })
})

test('a module of its own naming module shadows the binding', async () => {
  const { root, registry } = setup({
    'own.ts': "const module = { id: 'mine' }\nexport const id: string = module.id\n",
  })
  assert.equal((await registry.import<{ id: string }>(join(root, 'own.ts'))).id, 'mine')
})

test('an ES module that feature-detects module takes the CommonJS branch and keeps its ES exports', async () => {
  const { root, registry } = setup({
    'detect.ts':
      "export const api = { v: 1 }\nexport const took: string[] = []\nif (typeof module !== 'undefined' && module.exports) {\n  module.exports = api\n  took.push('cjs')\n} else {\n  took.push('global')\n}\n",
  })
  const ns = await registry.import<{ api: { v: number }; took: string[] }>(join(root, 'detect.ts'))
  assert.deepEqual(ns.took, ['cjs'])
  assert.deepEqual(Object.keys(ns).sort(), ['api', 'took'])
  assert.deepEqual(ns.api, { v: 1 })
})

test('with injectCjsGlobals off, module is not defined', async () => {
  const { root, registry } = setup(
    { 'off.ts': 'export const seen: string = typeof module\n' },
    { injectCjsGlobals: false },
  )
  assert.equal((await registry.import<{ seen: string }>(join(root, 'off.ts'))).seen, 'undefined')
})

const MODULE_REQUIRE_PROBE = [
  "const timers = (module && module['require']).call(module, 'timers')",
  'module.exports = {',
  "  own: Object.prototype.hasOwnProperty.call(module, 'require'),",
  "  enumerable: Object.keys(module).includes('require'),",
  '  same: module.require === require,',
  "  timers: timers.setImmediate === require('timers').setImmediate,",
  "  sibling: module.require('./sibling.cjs') === require('./sibling.cjs'),",
  '}',
].join('\n')

test("under moduleRequire 'own' a CommonJS module's module.require is its own require, not enumerable", async () => {
  const { root, registry } = setup(
    { 'probe.cjs': MODULE_REQUIRE_PROBE, 'sibling.cjs': 'module.exports = {}\n' },
    { moduleRequire: 'own' },
  )
  const probe = await registry.import<{ default: Record<string, boolean> }>(join(root, 'probe.cjs'))
  assert.deepEqual(probe.default, {
    own: true,
    enumerable: false,
    same: true,
    timers: true,
    sibling: true,
  })
})

test("under moduleRequire 'none' a CommonJS module's module object has no require", async () => {
  const { root, registry } = setup(
    { 'probe.cjs': 'module.exports = { require: typeof module.require }\n' },
    { moduleRequire: 'none' },
  )
  const probe = await registry.import<{ default: { require: string } }>(join(root, 'probe.cjs'))
  assert.equal(probe.default.require, 'undefined')
})

test("under moduleRequire 'own' a module mocked for the file comes back mocked through module.require", async () => {
  const { root, registry: _plain } = setup(
    {
      'probe.cjs': "module.exports = { which: module.require('./mocked.cjs').which }\n",
      'mocked.cjs': "module.exports = { which: 'real' }\n",
    },
    { moduleRequire: 'own' },
  )
  const mocked = join(root, 'mocked.cjs')
  const fail = (): never => {
    throw new Error('not part of the test')
  }
  const mocks: ModuleMockRegistry = {
    register: fail,
    decide: (id) => (id === mocked ? { mocked: true, id } : { mocked: false }),
    decideUnresolved: () => ({ mocked: false }),
    active: () => true,
    generation: () => 0,
    materialize: () => ({ which: 'mocked' }),
    mockFor: fail,
    createMockFromModule: fail,
    onResetModules: () => {},
    setAutomock: fail,
    onGenerateMock: fail,
    enterIsolation: fail,
    exitIsolation: fail,
    dispose: () => {},
  }
  const loader = createLoader(loaderOptionsFor(root, { policy: { moduleRequire: 'own' } }))
  const registry = loader.createFileRegistry(join(root, 'a.test.ts'), {
    tier: 'registry',
    moduleMocks: () => mocks,
  })
  const probe = await registry.import<{ default: { which: string } }>(join(root, 'probe.cjs'))
  assert.equal(probe.default.which, 'mocked')
})
