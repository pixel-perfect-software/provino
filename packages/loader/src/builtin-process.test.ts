// The builtin `process` a module gets: the running file's own copy when the worker hands its registry
// one (`FileRegistryOptions.fileProcess`, which the runner sets only under
// `orchestrator.processObject: 'per-file'`), through `require` and `import`, with or without
// `node:`, under both interops; the worker's one object when it hands none (`shared`), whatever the
// global `process` holds then (a stub a test put there).
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Loader, ModulePolicy } from '@provino/types'
import { afterAll, describe, expect, it } from 'provino'
import { loaderOptionsFor } from './internal/test-support.ts'
import { createLoader } from './loader.ts'

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

/** Node's own builtin, never a copy a runner serves this file. */
const workerProcess = createRequire(import.meta.url)('node:process') as NodeJS.Process

/**
 * What the loader's own native `import()` of the builtin gives here. The loader under test is itself
 * a module of this file, so the runner may serve that import this file's copy, not `workerProcess`.
 */
const importedProcess = (await import('node:process')).default

const FILES: Readonly<Record<string, string>> = {
  'required.ts':
    "module.exports = { bare: require('process'), prefixed: require('node:process') }\n",
  'imported.ts': [
    "import byDefault, { env } from 'node:process'",
    "import * as bare from 'process'",
    'export { bare, byDefault, env }',
    '',
  ].join('\n'),
}

function writeTree(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-loader-process-')))
  roots.push(root)
  for (const [path, content] of Object.entries(FILES)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

interface Required {
  readonly bare: unknown
  readonly prefixed: unknown
}

interface Imported {
  readonly bare: { readonly default: unknown }
  readonly byDefault: unknown
  readonly env: unknown
}

/** A file's own `process`, as an environment makes one: the worker's members, its own `env`. */
function fileCopy(value: string): NodeJS.Process {
  return Object.create(workerProcess, {
    env: { value: { PROVINO_VALUE: value }, enumerable: true, writable: true },
  }) as NodeJS.Process
}

/**
 * Which known object `value` is, by name: an assertion on the object itself would print a whole
 * `process` (the worker's environment included) when it fails.
 */
function nameOf(value: unknown, known: Readonly<Record<string, unknown>>): string {
  for (const [name, object] of Object.entries(known)) if (value === object) return name
  return `another ${typeof value}`
}

/** `load` while the global `process` is `value`, then the global as it was. */
async function withGlobalProcess<T>(value: NodeJS.Process, load: () => Promise<T>): Promise<T> {
  const before: unknown = Reflect.get(globalThis, 'process')
  Reflect.set(globalThis, 'process', value)
  try {
    return await load()
  } finally {
    Reflect.set(globalThis, 'process', before)
  }
}

/** A worker's loader over `root`. */
function loaderFor(root: string, interop: ModulePolicy['interopDefault']): Loader {
  return createLoader(loaderOptionsFor(root, { policy: { interopDefault: interop } }))
}

/**
 * One file's view of the builtin: a registry of `tier` (a fresh loader's, unless one is given), the
 * global `process` set to `globalProcess` while both modules load, and `fileProcess` the copy the
 * worker hands the registry, if any.
 */
async function loadFile(
  root: string,
  interop: ModulePolicy['interopDefault'],
  globalProcess: NodeJS.Process,
  fileProcess: NodeJS.Process | undefined,
  {
    loader = loaderFor(root, interop),
    tier = 'registry',
  }: { loader?: Loader; tier?: 'registry' | 'none' } = {},
): Promise<{ readonly required: Required; readonly imported: Imported }> {
  const file = loader.createFileRegistry(join(root, 'imported.ts'), {
    tier,
    ...(fileProcess === undefined ? {} : { fileProcess: () => fileProcess }),
  })
  try {
    return await withGlobalProcess(globalProcess, async () => ({
      required: await file.import<Required>(join(root, 'required.ts')),
      imported: await file.import<Imported>(join(root, 'imported.ts')),
    }))
  } finally {
    await file.dispose()
  }
}

describe.each(['node', 'babel'] as const)('interopDefault %s', (interop) => {
  it("a file whose global holds its own process gets it for require('process') and require('node:process')", async () => {
    const copy = fileCopy('first')
    const { required } = await loadFile(writeTree(), interop, copy, copy)
    const known = { copy, workerProcess }
    expect(nameOf(required.bare, known)).toBe('copy')
    expect(nameOf(required.prefixed, known)).toBe('copy')
  })

  it("and for import from 'node:process' and 'process': the default export, a named one and the namespace's default", async () => {
    const copy = fileCopy('first')
    const { imported } = await loadFile(writeTree(), interop, copy, copy)
    const known = {
      copy,
      workerProcess,
      'copy.env': copy.env,
      'workerProcess.env': workerProcess.env,
    }
    expect(nameOf(imported.byDefault, known)).toBe('copy')
    expect(nameOf(imported.env, known)).toBe('copy.env')
    expect(nameOf(imported.bare.default, known)).toBe('copy')
  })

  it('each file of the worker gets its own copy: none is kept from an earlier file', async () => {
    const root = writeTree()
    const first = fileCopy('first')
    const second = fileCopy('second')
    const one = await loadFile(root, interop, first, first)
    const two = await loadFile(root, interop, second, second)
    const known = { first, second, workerProcess, 'second.env': second.env }
    expect(nameOf(one.required.prefixed, known)).toBe('first')
    expect(nameOf(two.required.prefixed, known)).toBe('second')
    expect(nameOf(two.imported.byDefault, known)).toBe('second')
    expect(nameOf(two.imported.env, known)).toBe('second.env')
  })

  it('a file whose global is the worker’s process (shared) gets the worker’s one object in every file', async () => {
    const root = writeTree()
    const one = await loadFile(root, interop, workerProcess, undefined)
    const two = await loadFile(root, interop, workerProcess, undefined)
    // `babel` requires the builtin; `node` imports it.
    const native = interop === 'babel' ? workerProcess : importedProcess
    const known = { workerProcess }
    const imported = { native, 'native.env': native.env }
    for (const view of [one, two]) {
      expect(nameOf(view.required.bare, known)).toBe('workerProcess')
      expect(nameOf(view.required.prefixed, known)).toBe('workerProcess')
      expect(nameOf(view.imported.byDefault, imported)).toBe('native')
      expect(nameOf(view.imported.env, imported)).toBe('native.env')
    }
  })

  it('a file the worker hands no copy (shared) gets the worker’s process even while a test has stubbed the global one', async () => {
    const stub = fileCopy('stub')
    const view = await loadFile(writeTree(), interop, stub, undefined)
    // `babel` requires the builtin; `node` imports it.
    const native = interop === 'babel' ? workerProcess : importedProcess
    const known = {
      stub,
      workerProcess,
    }
    const imported = {
      stub,
      native,
      'stub.env': stub.env,
      'native.env': native.env,
    }
    expect(nameOf(view.required.bare, known)).toBe('workerProcess')
    expect(nameOf(view.required.prefixed, known)).toBe('workerProcess')
    expect(nameOf(view.imported.byDefault, imported)).toBe('native')
    expect(nameOf(view.imported.env, imported)).toBe('native.env')
    expect(nameOf(view.imported.bare.default, imported)).toBe('native')
  })

  it('under isolation none a module keeps the copy of the file that evaluated it', async () => {
    const root = writeTree()
    const loader = loaderFor(root, interop)
    const first = fileCopy('first')
    const second = fileCopy('second')
    const one = await loadFile(root, interop, first, first, { loader, tier: 'none' })
    const two = await loadFile(root, interop, second, second, { loader, tier: 'none' })
    const known = { first, second, workerProcess }
    expect(nameOf(one.required.prefixed, known)).toBe('first')
    expect(nameOf(two.required.prefixed, known)).toBe('first')
    expect(nameOf(two.imported.byDefault, known)).toBe('first')
  })
})
