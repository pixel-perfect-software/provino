// The builtin `vm` a module gets (`ModulePolicy.vmThisContext`): Node's own under `current`; under
// `outer` one object per worker, through `require` and `import`, with or without `node:`, whose
// this-context calls run in one context the worker keeps, holding Node's globals as the loader
// found them, apart from the global a test file runs on.
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as NodeVm from 'node:vm'
import type { Loader, ModulePolicy } from '@provino/types'
import { afterAll, describe, expect, it } from 'provino'
import { loaderOptionsFor } from './internal/test-support.ts'
import { createLoader } from './loader.ts'

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

const nodeVm = createRequire(import.meta.url)('node:vm') as typeof NodeVm
const workerProcess = createRequire(import.meta.url)('node:process') as NodeJS.Process

interface Required {
  readonly bare: typeof NodeVm
  readonly prefixed: typeof NodeVm
}

interface Imported {
  readonly byDefault: typeof NodeVm
  readonly named: typeof NodeVm.runInThisContext
}

function writeTree(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-loader-vm-')))
  roots.push(root)
  writeFileSync(
    join(root, 'required.ts'),
    "module.exports = { bare: require('vm'), prefixed: require('node:vm') }\n",
  )
  writeFileSync(
    join(root, 'imported.ts'),
    "import byDefault, { runInThisContext as named } from 'node:vm'\nexport { byDefault, named }\n",
  )
  return root
}

function loaderFor(root: string, vmThisContext: ModulePolicy['vmThisContext']): Loader {
  return createLoader(loaderOptionsFor(root, { policy: { vmThisContext } }))
}

async function loadFile(
  root: string,
  loader: Loader,
): Promise<{ readonly required: Required; readonly imported: Imported }> {
  const file = loader.createFileRegistry(join(root, 'imported.ts'), { tier: 'registry' })
  try {
    return {
      required: await file.import<Required>(join(root, 'required.ts')),
      imported: await file.import<Imported>(join(root, 'imported.ts')),
    }
  } finally {
    await file.dispose()
  }
}

describe('vmThisContext current', () => {
  it("serves Node's own vm, whose runInThisContext runs on the worker's global", async () => {
    const root = writeTree()
    const { required, imported } = await loadFile(root, loaderFor(root, 'current'))
    expect(required.bare).toBe(nodeVm)
    expect(required.prefixed).toBe(nodeVm)
    expect(imported.byDefault).toBe(nodeVm)
    expect(required.bare.runInThisContext('globalThis')).toBe(globalThis)
  })
})

describe('vmThisContext outer', () => {
  it('serves one object for both specifiers, require and import', async () => {
    const root = writeTree()
    const { required, imported } = await loadFile(root, loaderFor(root, 'outer'))
    expect(required.bare).not.toBe(nodeVm)
    expect(required.prefixed).toBe(required.bare)
    expect(imported.byDefault).toBe(required.bare)
    expect(imported.named).toBe(required.bare.runInThisContext)
  })

  it("runs this-context calls apart from the worker's global, with its own global and intrinsics", async () => {
    const root = writeTree()
    const { required } = await loadFile(root, loaderFor(root, 'outer'))
    const vm = required.bare
    expect(vm.runInThisContext('globalThis')).not.toBe(globalThis)
    expect(vm.runInThisContext('global === globalThis')).toBe(true)
    expect(vm.runInThisContext('Array')).not.toBe(Array)
    expect(vm.runInThisContext('typeof setTimeout')).toBe('function')
    vm.runInThisContext('(function (g) { Object.assign(global, g) })')({ provinoOuterMarker: 1 })
    expect(Reflect.has(globalThis, 'provinoOuterMarker')).toBe(false)
  })

  it('keeps the global’s process from when the loader was made, not one an environment assigned later', async () => {
    const root = writeTree()
    const before: unknown = Reflect.get(globalThis, 'process')
    const loader = loaderFor(root, 'outer')
    const copy = Object.create(workerProcess) as NodeJS.Process
    Reflect.set(globalThis, 'process', copy)
    try {
      const { required } = await loadFile(root, loader)
      const seen: unknown = required.bare.runInThisContext('process')
      // Compared by identity: an assertion on the objects would print a whole `process`.
      expect(seen === before).toBe(true)
      expect(seen === copy).toBe(false)
    } finally {
      Reflect.set(globalThis, 'process', before)
    }
  })

  it('a Script it makes runs there and is still a vm.Script; compileFunction keeps a parsingContext it is given', async () => {
    const root = writeTree()
    const { required } = await loadFile(root, loaderFor(root, 'outer'))
    const vm = required.bare
    const script = new vm.Script('globalThis')
    expect(script).toBeInstanceOf(vm.Script)
    expect(script).toBeInstanceOf(nodeVm.Script)
    expect(script.runInThisContext()).toBe(vm.runInThisContext('globalThis'))
    expect(vm.compileFunction('return globalThis')()).toBe(vm.runInThisContext('globalThis'))
    const context = vm.createContext({ marker: 1 })
    expect(vm.compileFunction('return typeof marker', [], { parsingContext: context })()).toBe(
      'number',
    )
  })

  it("shares the worker's Buffer, ArrayBuffer and Uint8Array, and its error classes take the worker's errors", async () => {
    const root = writeTree()
    const { required } = await loadFile(root, loaderFor(root, 'outer'))
    const vm = required.bare
    expect(vm.runInThisContext('Uint8Array')).toBe(Uint8Array)
    expect(vm.runInThisContext('ArrayBuffer')).toBe(ArrayBuffer)
    expect(vm.runInThisContext('Buffer')).toBe(Buffer)
    // The other typed arrays and the error classes stay the context's own, as in Jest.
    expect(vm.runInThisContext('Int32Array')).not.toBe(Int32Array)
    expect(vm.runInThisContext('Error')).not.toBe(Error)
    const check = vm.runInThisContext(
      '(function (v) { return [v instanceof Error, v instanceof TypeError, v instanceof RangeError] })',
    ) as (value: unknown) => readonly boolean[]
    expect(check(new TypeError('worker'))).toEqual([true, true, false])
    expect(check(new RangeError('worker'))).toEqual([true, false, true])
    expect(check({})).toEqual([false, false, false])
    const Suppressed: unknown = Reflect.get(globalThis, 'SuppressedError')
    if (typeof Suppressed === 'function') {
      const suppressed = vm.runInThisContext(
        '(function (v) { return [v instanceof SuppressedError, v instanceof Error] })',
      ) as (value: unknown) => readonly boolean[]
      expect(suppressed(Reflect.construct(Suppressed, [null, null]))).toEqual([true, true])
      expect(suppressed(new TypeError('worker'))).toEqual([false, true])
    }
    // Declared divergence (the outer context's error classes take every worker-realm error): an
    // `Error` the test made is an `Error` there, where Jest's test realm is not its main context's,
    // so Jest gives false. The loader's errors and the test's share the worker's realm here.
    expect(check(new Error('made by the test'))[0]).toBe(true)
    // Its own errors are still its own classes', and a subclass it declares takes no worker error.
    expect(
      vm.runInThisContext(
        '(() => { try { null.x } catch (e) { return [e instanceof Error, e instanceof TypeError] } })()',
      ),
    ).toEqual([true, true])
    const subclass = vm.runInThisContext(
      '(function (v) { class Own extends Error {} return [new Own() instanceof Error, v instanceof Own] })',
    ) as (value: unknown) => readonly boolean[]
    expect(subclass(new Error('worker'))).toEqual([true, false])
    // An error it makes is not the worker's.
    expect(vm.runInThisContext('new Error("there")') instanceof Error).toBe(false)
  })

  it("takes the worker's WebAssembly, so a memory made there has the worker's ArrayBuffer for a buffer", async () => {
    const root = writeTree()
    const { required } = await loadFile(root, loaderFor(root, 'outer'))
    const vm = required.bare
    // A module that exports one memory of one page, `mem`, instantiated there from bytes the test
    // holds.
    const bytes = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x05, 0x03, 0x01, 0x00, 0x01, 0x07, 0x07,
      0x01, 0x03, 0x6d, 0x65, 0x6d, 0x02, 0x00,
    ])
    const probe = vm.runInThisContext(`(async function (bytes) {
      const made = new WebAssembly.Memory({ initial: 1 })
      const module = new WebAssembly.Module(bytes)
      const exported = new WebAssembly.Instance(module, {}).exports.mem
      const pending = WebAssembly.instantiate(bytes)
      const instantiated = await pending
      return [
        made instanceof WebAssembly.Memory,
        made.buffer instanceof ArrayBuffer,
        exported instanceof WebAssembly.Memory,
        exported.buffer instanceof ArrayBuffer,
        pending instanceof Promise,
        instantiated instanceof Object,
        instantiated.instance instanceof Object,
        WebAssembly.Module.exports(module) instanceof Array,
        WebAssembly.Module.customSections(module, 'x') instanceof Array,
      ]
    })`) as (bytes: Uint8Array) => Promise<readonly boolean[]>
    // The memories are the shared classes with an `ArrayBuffer` buffer, as in Jest. The last five,
    // declared: what the worker's `WebAssembly` returns is a worker-realm object, so it is not an
    // instance of that context's own `Promise`, `Object` or `Array`, where Jest's is.
    expect(await probe(bytes)).toEqual([true, true, true, true, false, false, false, false, false])
    // Provino's own choice, a declared difference from Jest (whose test context never shares
    // `WebAssembly`, as the declared `Error` difference above): the outer context's is the worker's.
    expect(vm.runInThisContext('WebAssembly') === Reflect.get(globalThis, 'WebAssembly')).toBe(true)
  })

  it('is one context for every file of the worker, and a new one for another loader', async () => {
    const root = writeTree()
    const loader = loaderFor(root, 'outer')
    const one = await loadFile(root, loader)
    one.required.bare.runInThisContext('globalThis.writes = 1')
    const two = await loadFile(root, loader)
    expect(two.required.bare.runInThisContext('globalThis.writes')).toBe(1)
    const other = await loadFile(root, loaderFor(root, 'outer'))
    expect(other.required.bare.runInThisContext('typeof globalThis.writes')).toBe('undefined')
  })
})
