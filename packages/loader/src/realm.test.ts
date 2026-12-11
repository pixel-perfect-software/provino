// The `realm` tier (D283): a file's modules run in the file's own vm context, as jest-runtime
// runs each module's wrapper in the environment's `getVmContext()`. The worker still compiles one
// script per record and mode; a realm registry runs it with `runInContext`, inlines every evaluable
// `node_modules` package from its first load, parses JSON with the context's `JSON`, and serves
// Node's own `vm`. Builtins and `.node` addons stay the worker's. Under `registry` nothing changes.
// The cases that need Node's flags (`import()` in code compiled at run time) or a fresh process
// (V8's code cache) run the loader in a child.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type Context, createContext, runInContext } from 'node:vm'
import type {
  CompiledModuleEvent,
  FileRegistry,
  Loader,
  ModuleMockRegistry,
  ModulePolicy,
  TransformClaims,
} from '@provino/types'
import { afterAll, expect, onTestFinished, test } from 'provino'
import { RequireEsmError } from './errors.ts'
import type { RuntimeCapabilities } from './internal/edge-kind.ts'
import { createRecords } from './internal/records.ts'
import { Registry } from './internal/registry.ts'
import { findInstalledAddon, loaderOptionsFor } from './internal/test-support.ts'
import { createLoader } from './loader.ts'

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  roots.push(dir)
  return dir
}

function writeTree(files: Readonly<Record<string, string>>): string {
  const root = tempDir('provino-realm-')
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

const here = dirname(fileURLToPath(import.meta.url))

/** Counts its own evaluations on the global it runs against, and hands out values made there. */
const PACKAGE = {
  'node_modules/pkg/package.json': '{ "name": "pkg", "main": "index.js" }\n',
  'node_modules/pkg/index.js':
    'globalThis.__pkgEvaluations = (globalThis.__pkgEvaluations ?? 0) + 1\n' +
    'module.exports = { list: [], object: {}, error: new Error("e"), global: () => globalThis }\n',
  'node_modules/esm-pkg/package.json':
    '{ "name": "esm-pkg", "type": "module", "exports": "./index.js" }\n',
  'node_modules/esm-pkg/index.js':
    'globalThis.__esmPkgEvaluations = (globalThis.__esmPkgEvaluations ?? 0) + 1\n' +
    'export const list = []\n',
}

const FILES = {
  ...PACKAGE,
  'values.cjs':
    'module.exports = { list: [], object: {}, fn() {}, global: globalThis, wrapper: arguments.callee }\n',
  'counter.ts': 'export let count: number = 0\nexport function bump(): number { return ++count }\n',
  'uses-pkg.cjs': "module.exports = require('pkg')\n",
  'esm.ts':
    "import { list } from 'esm-pkg'\nexport const values = { list, local: [] as unknown[] }\n",
  'data.json': '{ "list": [1], "nested": { "a": 1 } }\n',
  'json.cjs': "module.exports = require('./data.json')\n",
  'vm.cjs':
    "const vm = require('vm')\n" +
    "module.exports = { vm, prefixed: require('node:vm'), thisContext: vm.runInThisContext('globalThis'), own: globalThis }\n",
  'vm-imported.ts': "import byDefault from 'node:vm'\nexport { byDefault }\n",
  'dynamic.cjs':
    "module.exports = { pending: import(Symbol('specifier')), loaded: import('./counter.ts') }\n",
  'builtins.cjs': "module.exports = { path: require('path'), events: require('node:events') }\n",
  'a.test.ts': '',
  'b.test.ts': '',
}

interface Values {
  readonly list: unknown[]
  readonly object: object
  readonly fn: () => void
  readonly global: object
  readonly wrapper: object
}

interface Realm {
  readonly context: Context
  readonly global: Record<string, unknown>
  readonly Array: unknown
  readonly Object: { readonly prototype: object }
  readonly Function: { readonly prototype: object }
  readonly Error: { readonly prototype: object }
}

function newRealm(): Realm {
  const context = createContext()
  return {
    context,
    global: runInContext('globalThis', context) as Record<string, unknown>,
    Array: runInContext('Array', context),
    Object: runInContext('Object', context) as Realm['Object'],
    Function: runInContext('Function', context) as Realm['Function'],
    Error: runInContext('Error', context) as Realm['Error'],
  }
}

function setup(policy: Partial<ModulePolicy> = {}): { root: string; loader: Loader } {
  const root = writeTree(FILES)
  return { root, loader: createLoader(loaderOptionsFor(root, { policy })) }
}

/** A realm registry for `file` over a new context, disposed when the test ends. */
function realmFile(loader: Loader, root: string, file = 'a.test.ts'): [FileRegistry, Realm] {
  const realm = newRealm()
  const registry = loader.createFileRegistry(join(root, file), {
    tier: 'realm',
    context: () => realm.context,
  })
  onTestFinished(() => {
    registry.dispose()
  })
  return [registry, realm]
}

test("a module's values are its context's: arrays, objects, functions, its global", () => {
  const { root, loader } = setup()
  const [registry, realm] = realmFile(loader, root)
  const values = registry.require<Values>(join(root, 'values.cjs'))
  expect(values.list.constructor).toBe(realm.Array)
  expect(Object.getPrototypeOf(values.list)).not.toBe(Array.prototype)
  expect(Object.getPrototypeOf(values.object)).toBe(realm.Object.prototype)
  expect(Object.getPrototypeOf(values.fn)).toBe(realm.Function.prototype)
  expect(values.global).toBe(realm.global)
  // The wrapper function itself was made in the context.
  expect(Object.getPrototypeOf(values.wrapper)).toBe(realm.Function.prototype)
})

test('two files, two realms, and a new wrapper per evaluation', () => {
  const { root, loader } = setup()
  const [first, firstRealm] = realmFile(loader, root, 'a.test.ts')
  const [second, secondRealm] = realmFile(loader, root, 'b.test.ts')
  const a = first.require<Values>(join(root, 'values.cjs'))
  const b = second.require<Values>(join(root, 'values.cjs'))
  expect(a.list.constructor).toBe(firstRealm.Array)
  expect(b.list.constructor).toBe(secondRealm.Array)
  expect(a.wrapper).not.toBe(b.wrapper)
  // One file's registry caches its instance: a second `require` is the same module.
  expect(first.require<Values>(join(root, 'values.cjs'))).toBe(a)
})

test('a registry registry still evaluates in the worker realm', () => {
  const { root, loader } = setup()
  const registry = loader.createFileRegistry(join(root, 'a.test.ts'), { tier: 'registry' })
  onTestFinished(() => {
    registry.dispose()
  })
  const values = registry.require<Values>(join(root, 'values.cjs'))
  expect(values.list.constructor).toBe(Array)
  expect(values.global).toBe(globalThis)
  // And the package stays the worker's: one evaluation, Node's cached exports.
  const pkg = registry.require<{ list: unknown[] }>(join(root, 'uses-pkg.cjs'))
  expect(pkg.list.constructor).toBe(Array)
})

test('a realm registry whose context is not made yet refuses to evaluate, never in the worker realm', () => {
  const { root, loader } = setup()
  let context: Context | undefined
  const registry = loader.createFileRegistry(join(root, 'a.test.ts'), {
    tier: 'realm',
    context: () => context,
  })
  onTestFinished(() => {
    registry.dispose()
  })
  expect(() => registry.require(join(root, 'values.cjs'))).toThrow(
    expect.objectContaining({ code: 'LOADER_NO_REALM_CONTEXT' }),
  )
  // A JSON module too: it would be parsed with the worker's `JSON`.
  expect(() => registry.require(join(root, 'data.json'))).toThrow(
    expect.objectContaining({ code: 'LOADER_NO_REALM_CONTEXT' }),
  )
  context = createContext()
  // Read at each evaluation: a module evaluated once the context exists is the context's.
  const later = registry.require<{ list: unknown[] }>(join(root, 'uses-pkg.cjs'))
  expect(later.list.constructor).toBe(runInContext('Array', context))
})

test('a node_modules package is evaluated once per file, in that file’s context', () => {
  const { root, loader } = setup()
  const [first, firstRealm] = realmFile(loader, root, 'a.test.ts')
  const [second, secondRealm] = realmFile(loader, root, 'b.test.ts')
  // Another test may have loaded the package into the worker under `registry`; these loads don't.
  const workerEvaluations: unknown = Reflect.get(globalThis, '__pkgEvaluations')
  type Pkg = { list: unknown[]; object: object; error: Error; global: () => object }
  const a = first.require<Pkg>(join(root, 'uses-pkg.cjs'))
  expect(first.require<Pkg>(join(root, 'uses-pkg.cjs'))).toBe(a)
  expect(first.require<Pkg>('pkg', join(root, 'a.test.ts') as never)).toBe(a)
  const b = second.require<Pkg>(join(root, 'uses-pkg.cjs'))
  expect(b).not.toBe(a)
  expect(firstRealm.global.__pkgEvaluations).toBe(1)
  expect(secondRealm.global.__pkgEvaluations).toBe(1)
  expect(Reflect.get(globalThis, '__pkgEvaluations')).toBe(workerEvaluations)
  expect(a.list.constructor).toBe(firstRealm.Array)
  expect(Object.getPrototypeOf(a.object)).toBe(firstRealm.Object.prototype)
  expect(Object.getPrototypeOf(a.error)).toBe(firstRealm.Error.prototype)
  expect(a.global()).toBe(firstRealm.global)
  expect(b.global()).toBe(secondRealm.global)
})

test('an ES module package under node interop is linked into the file, never preloaded natively', async () => {
  const { root, loader } = setup({ interopDefault: 'node' })
  const [registry, realm] = realmFile(loader, root)
  const { values } = await registry.import<{ values: { list: unknown[]; local: unknown[] } }>(
    join(root, 'esm.ts'),
  )
  expect(values.local.constructor).toBe(realm.Array)
  expect(values.list.constructor).toBe(realm.Array)
  expect(realm.global.__esmPkgEvaluations).toBe(1)
  expect(Reflect.get(globalThis, '__esmPkgEvaluations')).toBeUndefined()
})

test("an import() a context module makes returns the context's promise, and a specifier's TypeError is the context's", async () => {
  const { root, loader } = setup()
  const [registry, realm] = realmFile(loader, root)
  const { pending, loaded } = registry.require<{
    pending: Promise<unknown>
    loaded: Promise<object>
  }>(join(root, 'dynamic.cjs'))
  const ContextPromise = runInContext('Promise', realm.context)
  expect(pending).toBeInstanceOf(ContextPromise)
  expect(loaded).toBeInstanceOf(ContextPromise)
  const error = await pending.then(
    () => undefined,
    (reason: unknown) => reason,
  )
  expect(Object.getPrototypeOf(error)).toBe(runInContext('TypeError.prototype', realm.context))
  expect(await loaded).toHaveProperty('bump')
})

test("a JSON module is parsed with the context's JSON", () => {
  const { root, loader } = setup()
  const [registry, realm] = realmFile(loader, root)
  const data = registry.require<{ list: unknown[]; nested: object }>(join(root, 'json.cjs'))
  expect(Object.getPrototypeOf(data)).toBe(realm.Object.prototype)
  expect(Object.getPrototypeOf(data.nested)).toBe(realm.Object.prototype)
  expect(data.list.constructor).toBe(realm.Array)
})

interface SeenVm {
  readonly vm: object
  readonly prefixed: object
  readonly thisContext: object
  readonly own: object
}

test("the builtin vm is Node's own at every tier: its this-context is the worker's", async () => {
  const nodeVm = createRequire(import.meta.url)('node:vm') as object
  const { root, loader } = setup()
  const [inRealm, realm] = realmFile(loader, root)
  const seen = inRealm.require<SeenVm>(join(root, 'vm.cjs'))
  expect(seen.vm).toBe(nodeVm)
  expect(seen.prefixed).toBe(nodeVm)
  expect(seen.thisContext).toBe(globalThis)
  expect(seen.own).toBe(realm.global)

  // At `registry` there is no context of the file's own: the same `vm`, by `require` and by
  // `import`, runs on the global the worker runs, in one realm.
  const inRegistry = loader.createFileRegistry(join(root, 'b.test.ts'), { tier: 'registry' })
  try {
    const required = inRegistry.require<SeenVm>(join(root, 'vm.cjs'))
    expect(required.vm).toBe(nodeVm)
    expect(required.prefixed).toBe(nodeVm)
    expect(required.thisContext).toBe(globalThis)
    expect(required.own).toBe(globalThis)
    const imported = await inRegistry.import<{ byDefault: object }>(join(root, 'vm-imported.ts'))
    expect(imported.byDefault).toBe(nodeVm)
  } finally {
    await inRegistry.dispose()
  }
})

test('builtins and a .node addon stay the worker’s, shared by every file', (t) => {
  const { root, loader } = setup()
  const [first] = realmFile(loader, root, 'a.test.ts')
  const [second] = realmFile(loader, root, 'b.test.ts')
  const requireHere = createRequire(import.meta.url)
  type Builtins = { path: object; events: object }
  const a = first.require<Builtins>(join(root, 'builtins.cjs'))
  const b = second.require<Builtins>(join(root, 'builtins.cjs'))
  expect(a.path).toBe(requireHere('node:path'))
  expect(b.events).toBe(requireHere('node:events'))
  // An addon that is already installed (oxc-parser's binding): `process.dlopen` can't load one
  // twice, so it is never evaluated per file.
  const addon = findInstalledAddon()
  if (addon === null) {
    t.skip('no @oxc-parser/binding-* package is installed for this platform')
    return
  }
  expect(first.require(addon)).toBe(requireHere(addon))
  expect(second.require(addon)).toBe(requireHere(addon))
})

test('isolateModules and resetModules make new instances in the same context', () => {
  const { root, loader } = setup()
  const [registry, realm] = realmFile(loader, root)
  type Counter = { bump: () => number; count: number }
  const counter = registry.require<Counter>(join(root, 'counter.ts'))
  counter.bump()
  const isolated = registry.isolateModules(() => {
    const inner = registry.require<Counter>(join(root, 'counter.ts'))
    const pkg = registry.require<{ list: unknown[] }>(join(root, 'uses-pkg.cjs'))
    expect(pkg.list.constructor).toBe(realm.Array)
    return inner
  })
  expect(isolated).not.toBe(counter)
  expect(isolated.bump()).toBe(1)
  expect(Object.getPrototypeOf(isolated.bump)).toBe(realm.Function.prototype)
  registry.require(join(root, 'uses-pkg.cjs'))
  registry.resetModules()
  const reset = registry.require<Counter>(join(root, 'counter.ts'))
  expect(reset).not.toBe(counter)
  expect(reset.bump()).toBe(1)
  const pkg = registry.require<{ list: unknown[] }>(join(root, 'uses-pkg.cjs'))
  expect(pkg.list.constructor).toBe(realm.Array)
  // The isolated layer, the file's first load and the load after the reset: three evaluations.
  expect(realm.global.__pkgEvaluations).toBe(3)
})

test('the compile listeners hear of each script once, however many contexts run it', () => {
  const { root, loader } = setup()
  const events: CompiledModuleEvent[] = []
  const stop = loader.onModuleCompiled((event) => events.push(event))
  onTestFinished(stop)
  for (const file of ['a.test.ts', 'b.test.ts']) {
    const [registry] = realmFile(loader, root, file)
    registry.require(join(root, 'values.cjs'))
    registry.require(join(root, 'uses-pkg.cjs'))
  }
  const counts: Record<string, number> = {}
  for (const event of events) {
    const name = event.scriptUrl.slice(root.length + 1)
    counts[name] = (counts[name] ?? 0) + 1
  }
  expect(counts).toEqual({ 'values.cjs': 1, 'uses-pkg.cjs': 1, 'node_modules/pkg/index.js': 1 })
})

/** Runs `source` as an ES module in a child Node on the package's source, and parses what it prints. */
function child<T>(source: string, args: readonly string[], flags: readonly string[] = []): T {
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const run = spawnSync(
    process.execPath,
    [...flags, '--conditions=provino-source', '--input-type=module', '-e', source, ...args],
    { cwd: join(here, '..'), encoding: 'utf8', timeout: 60_000, env },
  )
  expect(run.status, `the child failed (${run.status}): ${run.stderr}`).toBe(0)
  return JSON.parse(run.stdout) as T
}

/**
 * Two realm registries over the fixture's index with the code cache in `dir`; prints what V8 said
 * of each script's data (`null` for none given) and whether each file's values are its context's.
 */
const CODE_CACHE_CHILD = `
import { createContext, runInContext } from 'node:vm'
import { neutralPolicy } from '@provino/policy'
import { createResolver } from '@provino/resolver'
import { createPipeline } from '@provino/transform'
const { createRecords } = await import(${JSON.stringify(join(here, 'internal', 'records.ts'))})
const { Registry } = await import(${JSON.stringify(join(here, 'internal', 'registry.ts'))})
const [root, dir] = process.argv.slice(1)
const state = createRecords({
  root,
  engine: 'runner',
  resolver: createResolver({ root, mappers: [], extensions: ['.cjs', '.js'], tsconfig: false }),
  transformer: createPipeline({ root, typescript: 'oxc', tsconfig: false, hoist: null, cache: false }),
  policy: neutralPolicy.module,
  codeCache: dir,
})
const own = []
for (let file = 0; file < 2; file++) {
  const context = createContext()
  const registry = new Registry(state, false, () => context)
  const value = registry.loadSync(root + '/index.cjs', root + '/index.cjs', true)
  own.push(value.list.constructor === runInContext('Array', context))
}
state.codeCache.write()
const rejected = [...state.records.values()].map((record) => record.compiledSync?.script?.cachedDataRejected ?? null)
state.codeCache.close()
process.stdout.write(JSON.stringify({ own, rejected }))
`

test("V8 accepts a code-cache entry for a script every file's context runs", () => {
  const root = writeTree({
    'index.cjs': "module.exports = { list: require('./lib.cjs').make() }\n",
    'lib.cjs': 'exports.make = function make() { return [1, 2, 3] }\n',
  })
  const dir = tempDir('provino-realm-code-cache-')
  type Seen = { own: boolean[]; rejected: (boolean | null)[] }
  const cold = child<Seen>(CODE_CACHE_CHILD, [root, dir])
  expect(cold).toEqual({ own: [true, true], rejected: [null, null] })
  const warm = child<Seen>(CODE_CACHE_CHILD, [root, dir])
  // `false`, not `null`: V8 was given each script's data and took it.
  expect(warm).toEqual({ own: [true, true], rejected: [false, false] })
})

/** A realm registry whose module calls `import()` from code it compiles at run time. */
const DYNAMIC_IMPORT_CHILD = `
import { createContext, runInContext } from 'node:vm'
const { createLoader } = await import(${JSON.stringify(join(here, 'loader.ts'))})
const { neutralPolicy } = await import('@provino/policy')
const { createResolver } = await import('@provino/resolver')
const { createPipeline } = await import('@provino/transform')
const [root] = process.argv.slice(1)
const loader = createLoader({
  root,
  engine: 'runner',
  resolver: createResolver({ root, mappers: [], extensions: ['.ts', '.mjs', '.cjs'], tsconfig: false }),
  transformer: createPipeline({ root, typescript: 'oxc', tsconfig: false, hoist: null, cache: false }),
  policy: neutralPolicy.module,
})
const out = []
for (const file of ['a.test.ts', 'b.test.ts']) {
  const context = createContext()
  const registry = loader.createFileRegistry(root + '/' + file, { tier: 'realm', context: () => context })
  const loads = registry.require(root + '/loads.cjs')
  const namespace = await loads.viaEval()
  out.push({ count: namespace.bump(), again: (await loads.viaEval()).bump(), ownList: namespace.list.constructor === runInContext('Array', context) })
  registry.dispose()
}
process.stdout.write(JSON.stringify(out))
`

test('import() in code a context module compiles at run time loads through the file’s registry', () => {
  const root = writeTree({
    'counter.mjs':
      'export let count = 0\nexport const list = []\nexport function bump() { return ++count }\n',
    'loads.cjs': 'exports.viaEval = () => eval("import(\'./counter.mjs\')")\n',
    'a.test.ts': '',
    'b.test.ts': '',
  })
  const out = child<unknown>(
    DYNAMIC_IMPORT_CHILD,
    [root],
    ['--experimental-vm-modules', '--no-warnings'],
  )
  // Each file's own counter, evaluated in its own context; the second import() is the same module.
  expect(out).toEqual([
    { count: 1, again: 2, ownList: true },
    { count: 1, again: 2, ownList: true },
  ])
})

/** An ES module package no transform takes, as Jest's default `transformIgnorePatterns` leave it. */
const UNTRANSFORMED_ESM = {
  'node_modules/esm-only/package.json':
    '{ "name": "esm-only", "type": "module", "exports": "./index.js" }\n',
  'node_modules/esm-only/index.js':
    "import { config } from './config.js'\nexport const name = config.name\n",
  'node_modules/esm-only/config.js': "export const config = { name: 'esm' }\n",
  'imports.mjs': "export { name } from 'esm-only'\n",
  'requires.cjs': "module.exports = require('esm-only')\n",
  'imports.test.ts': "export { name } from 'esm-only'\n",
}

const LEAVES_NODE_MODULES: TransformClaims = {
  patterns: ['\\.[jt]sx?$'],
  ignorePatterns: ['/node_modules/', '\\.pnp\\.[^\\/]+$'],
}

/** Node with `--experimental-vm-modules` before 24.9: ES modules in `vm`, none evaluated synchronously. */
const VM_MODULES_ASYNC: RuntimeCapabilities = { vmModules: true, syncEvaluate: false }
const NO_VM_MODULES: RuntimeCapabilities = { vmModules: false, syncEvaluate: false }

/** A realm registry over `root` with the dialect's `require-esm` text and the given capabilities. */
function requireEsmRealm(
  root: string,
  runtime: RuntimeCapabilities,
  policy: Partial<ModulePolicy> = {},
  mocks: ModuleMockRegistry | null = null,
): Registry {
  const state = createRecords(
    loaderOptionsFor(root, {
      policy: {
        edgeResolveKind: 'importer-format',
        messages: { 'require-esm': 'Must use import to load ES Module: {path}' },
        ...policy,
      },
      transformClaims: LEAVES_NODE_MODULES,
    }),
    runtime,
  )
  const context = createContext()
  const registry = new Registry(state, false, () => context)
  registry.context = { mocks, scope: null, process: null }
  return registry
}

function isRequireEsm(path: string): (error: unknown) => boolean {
  return (error) =>
    error instanceof RequireEsmError &&
    error.message === `Must use import to load ES Module: ${path}`
}

test('an untransformed ES module package is refused at the realm tier only where Jest would require it', async () => {
  const root = writeTree(UNTRANSFORMED_ESM)
  const index = join(root, 'node_modules/esm-only/index.js')
  for (const interopDefault of ['babel', 'node'] as const) {
    // An import from a file that runs as an ES module loads it, as Jest's ESM loader does.
    const esm = requireEsmRealm(root, VM_MODULES_ASYNC, { interopDefault })
    const imported = (await esm.load(join(root, 'imports.mjs'), root, true)) as { name: string }
    expect(imported.name).toBe('esm')
    // A require of it is refused.
    expect(() =>
      requireEsmRealm(root, VM_MODULES_ASYNC, { interopDefault }).loadSync(
        join(root, 'requires.cjs'),
        root,
        true,
      ),
    ).toThrow(RequireEsmError)
    // So is an import from a file that runs as CommonJS (Jest's `cli/transform-node-modules-ignored`).
    const cjsRun = requireEsmRealm(root, VM_MODULES_ASYNC, { interopDefault })
    await expect(cjsRun.load(join(root, 'imports.test.ts'), root, true)).rejects.toSatisfy(
      isRequireEsm(index),
    )
    // Without vm modules nothing runs as an ES module: every edge is a require.
    const noVm = requireEsmRealm(root, NO_VM_MODULES, { interopDefault })
    await expect(noVm.load(join(root, 'imports.mjs'), root, true)).rejects.toSatisfy(
      isRequireEsm(index),
    )
  }
})

test('a mocked untransformed ES module package is never refused or loaded at the realm tier', async () => {
  const root = writeTree(UNTRANSFORMED_ESM)
  const index = join(root, 'node_modules/esm-only/index.js')
  const fail = (): never => {
    throw new Error('not part of the test')
  }
  const decided: string[] = []
  const mocks: ModuleMockRegistry = {
    register: fail,
    decide: (id) => {
      decided.push(id)
      return id === index ? { mocked: true, id } : { mocked: false }
    },
    decideUnresolved: () => ({ mocked: false }),
    active: () => true,
    generation: () => 0,
    materialize: () => ({ name: 'mock' }),
    mockFor: fail,
    createMockFromModule: fail,
    onResetModules: () => {},
    setAutomock: fail,
    onGenerateMock: fail,
    enterIsolation: fail,
    exitIsolation: fail,
    dispose: () => {},
  }
  for (const interopDefault of ['babel', 'node'] as const) {
    decided.length = 0
    const registry = requireEsmRealm(root, NO_VM_MODULES, { interopDefault }, mocks)
    const loaded = (await registry.load(join(root, 'imports.test.ts'), root, true)) as {
      name: string
    }
    expect(loaded.name).toBe('mock')
    expect(decided).toContain(index)
  }
})

// A run-time `require` caches its edge on the requiring module's record. A later file's link walks
// that module's static deps only, so an edge to a file that has gone since (a virtual mock's
// target a test deleted) or that never transformed fails only if it runs again, as in Jest.
const RUNTIME_EDGES = {
  'lib/load.cjs': 'module.exports = (p) => require(p)\n',
  'bad.ts': 'export const = 1\n',
  'a.test.cjs': '',
  'b.test.cjs': "module.exports = require('./lib/load.cjs')\n",
}

/** A module-mock registry that mocks one resolved id with `value`, as a virtual factory mock. */
function mocksFor(id: string, value: unknown): ModuleMockRegistry {
  const fail = (): never => {
    throw new Error('not part of the test')
  }
  return {
    register: fail,
    decide: (resolved) => (resolved === id ? { mocked: true, id } : { mocked: false }),
    decideUnresolved: () => ({ mocked: false }),
    active: () => true,
    generation: () => 0,
    materialize: () => value,
    mockFor: fail,
    createMockFromModule: fail,
    onResetModules: () => {},
    setAutomock: fail,
    onGenerateMock: fail,
    enterIsolation: fail,
    exitIsolation: fail,
    dispose: () => {},
  }
}

test('a later file links a module whose run-time require reached a mocked file that is gone since', async () => {
  const root = writeTree(RUNTIME_EDGES)
  const gone = join(tempDir('provino-realm-gone-'), 'x.js')
  writeFileSync(gone, 'module.exports = { real: true }\n')
  const loader = createLoader(loaderOptionsFor(root))
  const mocked = { mocked: true }
  const first = loader.createFileRegistry(join(root, 'a.test.cjs'), {
    tier: 'realm',
    context: () => newRealm().context,
    moduleMocks: () => mocksFor(gone, mocked),
  })
  const load = first.require<(path: string) => unknown>(join(root, 'lib/load.cjs'))
  expect(load(gone)).toBe(mocked)
  first.dispose()
  rmSync(gone)
  const [second] = realmFile(loader, root, 'b.test.cjs')
  const loaded = await second.import<{ default: (path: string) => unknown }>(
    join(root, 'b.test.cjs'),
  )
  expect(typeof loaded.default).toBe('function')
})

test('a later file links a module whose run-time require reached a file that failed to transform', async () => {
  const root = writeTree(RUNTIME_EDGES)
  const loader = createLoader(loaderOptionsFor(root))
  const [first] = realmFile(loader, root, 'a.test.cjs')
  const load = first.require<(path: string) => unknown>(join(root, 'lib/load.cjs'))
  expect(() => load(join(root, 'bad.ts'))).toThrow()
  const [second] = realmFile(loader, root, 'b.test.cjs')
  const loaded = await second.import<{ default: (path: string) => unknown }>(
    join(root, 'b.test.cjs'),
  )
  expect(typeof loaded.default).toBe('function')
  // The edge still fails when it runs again.
  expect(() => loaded.default(join(root, 'bad.ts'))).toThrow()
})
