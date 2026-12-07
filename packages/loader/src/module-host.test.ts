// B25g: the loader's module host (`loader.moduleHost`, a Vite project's plugins in the worker). On
// the async path its `resolveId` is asked before the resolver (a virtual id is a user module only
// it loads) and a module's code goes through its `transform` before the pipeline; a `require`
// never asks it; what it throws fails the file that reached it.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { neutralPolicy } from '@provino/policy'
import type { SerializedLoaderConfig } from '@provino/types'
import { afterAll, expect, test } from 'provino'
import { createProjectLoader } from './project.ts'

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function writeTree(files: Readonly<Record<string, string>>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-loader-host-')))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

// A host as a plugin host gives one: a virtual module, a transform, a transform that throws.
const HOST = `
export default async function factory(context) {
  if (context.options.fail) throw new Error('no config to read')
  return {
    async resolveId(specifier) {
      return specifier === 'virtual:answer'
        ? { type: 'virtual', id: '\\0virtual:answer', file: false }
        : null
    },
    async load(id) {
      return id === '\\0virtual:answer' ? { code: 'export const answer = 42\\n', map: null } : null
    },
    async transform(code, id) {
      if (id.endsWith('/broken.ts')) throw new Error('the plugin broke')
      return id.endsWith('/marked.ts') ? { code: code.replace('__MARK__', '"marked"'), map: null } : null
    },
  }
}
`

function config(root: string, options: Record<string, boolean> = {}): SerializedLoaderConfig {
  return {
    hoist: null,
    moduleScope: [],
    extensions: ['.ts', '.js', '.json'],
    conditions: ['node'],
    tsconfig: false,
    mappers: [],
    typescript: 'oxc',
    moduleHost: {
      factory: { module: join(root, 'host.mjs'), export: 'default' },
      options,
    },
  }
}

test('an import reaches a virtual module the host loads and a module it transforms', async () => {
  const root = writeTree({
    'host.mjs': HOST,
    'marked.ts': 'export const marked: string = __MARK__\n',
    'entry.test.ts': [
      "import { answer } from 'virtual:answer'",
      "import { marked } from './marked.ts'",
      'export const seen = { answer, marked }',
      '',
    ].join('\n'),
  })
  const loader = await createProjectLoader(root, config(root), neutralPolicy.module)
  const registry = loader.createFileRegistry(join(root, 'entry.test.ts'), { tier: 'registry' })
  const entry = await registry.import<{ seen: unknown }>(join(root, 'entry.test.ts'))
  expect(entry.seen).toEqual({ answer: 42, marked: 'marked' })
})

test('a dynamic import asks the host too', async () => {
  const root = writeTree({
    'host.mjs': HOST,
    'entry.test.ts': "export const load = () => import('virtual:answer')\n",
  })
  const loader = await createProjectLoader(root, config(root), neutralPolicy.module)
  const registry = loader.createFileRegistry(join(root, 'entry.test.ts'), { tier: 'registry' })
  const entry = await registry.import<{ load: () => Promise<{ answer: number }> }>(
    join(root, 'entry.test.ts'),
  )
  expect((await entry.load()).answer).toBe(42)
})

test('a require never asks the host: its module is the file as written', async () => {
  const root = writeTree({
    'host.mjs': HOST,
    'marked.ts': 'export const marked: string = __MARK__\n',
    'entry.test.cjs': "module.exports = require('./marked.ts')\n",
  })
  const loader = await createProjectLoader(root, config(root), neutralPolicy.module)
  const registry = loader.createFileRegistry(join(root, 'entry.test.cjs'), { tier: 'registry' })
  expect(() => registry.require(join(root, 'entry.test.cjs'))).toThrow(/__MARK__ is not defined/)
})

test('a hook that throws fails the file that reached its module, with its error', async () => {
  const root = writeTree({
    'host.mjs': HOST,
    'broken.ts': 'export const broken = 1\n',
    'entry.test.ts': "export { broken } from './broken.ts'\n",
  })
  const loader = await createProjectLoader(root, config(root), neutralPolicy.module)
  const registry = loader.createFileRegistry(join(root, 'entry.test.ts'), { tier: 'registry' })
  await expect(registry.import(join(root, 'entry.test.ts'))).rejects.toMatchObject({
    code: 'LOADER_MODULE_HOST_FAILED',
    message: expect.stringMatching(/^transform failed for .*broken\.ts from .*entry\.test\.ts$/),
    cause: expect.objectContaining({ message: 'the plugin broke' }),
  })
})

test('a test file the caller read is the text the host transforms, and is not read again', async () => {
  const root = writeTree({
    'host.mjs': HOST,
    'entry.test.ts': 'export const seen: string = "disk"\n',
  })
  const file = join(root, 'entry.test.ts')
  const loader = await createProjectLoader(root, config(root), neutralPolicy.module)
  // Text that differs from the disk's proves no read of the file happened for the host or the load.
  const registry = loader.createFileRegistry(file, {
    tier: 'registry',
    entrySource: 'export const seen: string = "given"\n',
  })
  const entry = await registry.import<{ seen: string }>(file)
  expect(entry.seen).toBe('given')
})

test('a factory that throws rejects the loader with LOADER_MODULE_HOST_FAILED', async () => {
  const root = writeTree({ 'host.mjs': HOST })
  await expect(
    createProjectLoader(root, config(root, { fail: true }), neutralPolicy.module),
  ).rejects.toMatchObject({ code: 'LOADER_MODULE_HOST_FAILED' })
})

/** A host whose hooks a test names: each throws or answers as the options say. */
const FAILING_HOST = `
export default async function factory(context) {
  return {
    async resolveId(specifier) {
      if (specifier === 'virtual:boom') throw new Error('resolveId broke')
      if (specifier === 'virtual:load-boom') return { type: 'virtual', id: '\\0virtual:load-boom', file: false }
      if (specifier === 'with-query') return { type: 'virtual', id: context.root + '/data.ts?flavour', file: true }
      return null
    },
    async load(id) {
      if (id === '\\0virtual:load-boom') throw new Error('load broke')
      return null
    },
    async transform() {
      return null
    },
  }
}
`

/** Microtasks until `promise` settles: each `await null` is one. */
async function ticksUntil(promise: Promise<unknown>): Promise<number> {
  let settled = false
  promise.then(
    () => {
      settled = true
    },
    () => {
      settled = true
    },
  )
  let ticks = 0
  while (!settled) {
    ticks++
    await null
  }
  return ticks
}

test('without a host, linking an import costs no microtask of the host', async () => {
  const deps = 20
  const tree: Record<string, string> = { 'none.test.ts': 'export const none = 0\n' }
  const lines: string[] = []
  for (let i = 0; i < deps; i++) {
    tree[`dep${i}.ts`] = `export const v${i} = ${i}\n`
    lines.push(`import { v${i} } from './dep${i}.ts'`)
  }
  tree['many.test.ts'] =
    `${lines.join('\n')}\nexport const sum = ${Array.from({ length: deps }, (_, i) => `v${i}`).join(' + ')}\n`
  const root = writeTree(tree)
  const { moduleHost: _none, ...plain } = config(root)
  const ticksFor = async (entry: string): Promise<number> => {
    const loader = await createProjectLoader(root, plain, neutralPolicy.module)
    const registry = loader.createFileRegistry(join(root, entry), { tier: 'registry' })
    return ticksUntil(registry.import(join(root, entry)))
  }
  const without = await ticksFor('none.test.ts')
  const withDeps = await ticksFor('many.test.ts')
  // One microtask a dep is the external preload's `await`; a host's step adds none without a host.
  expect(withDeps - without).toBeLessThanOrEqual(deps)
})

test('a module dropped for watch goes through the host again', async () => {
  const root = writeTree({
    'host.mjs': HOST,
    'marked.ts': 'export const marked: string = __MARK__\n',
    'entry.test.ts': "export { marked } from './marked.ts'\n",
  })
  const loader = await createProjectLoader(root, config(root), neutralPolicy.module)
  const entry = join(root, 'entry.test.ts')
  const first = loader.createFileRegistry(entry, { tier: 'registry' })
  expect((await first.import<{ marked: string }>(entry)).marked).toBe('marked')
  first.dispose()
  writeFileSync(join(root, 'marked.ts'), 'export const marked: string = __MARK__ + "!"\n')
  loader.dropRecords([join(root, 'marked.ts')])
  const second = loader.createFileRegistry(entry, { tier: 'registry' })
  expect((await second.import<{ marked: string }>(entry)).marked).toBe('marked!')
})

test('a module a require loaded before the host saw it fails the import that reaches it', async () => {
  const root = writeTree({
    'host.mjs': HOST,
    'marked.ts': "export const soft: string = '__MARK__'\n",
    'early.test.cjs': "module.exports = require('./marked.ts')\n",
    'entry.test.ts': "export { soft } from './marked.ts'\n",
  })
  const loader = await createProjectLoader(root, config(root), neutralPolicy.module)
  const early = loader.createFileRegistry(join(root, 'early.test.cjs'), { tier: 'registry' })
  expect(early.require<{ soft: string }>(join(root, 'early.test.cjs')).soft).toBe('__MARK__')
  const entry = loader.createFileRegistry(join(root, 'entry.test.ts'), { tier: 'registry' })
  await expect(entry.import(join(root, 'entry.test.ts'))).rejects.toMatchObject({
    code: 'LOADER_MODULE_HOST_FAILED',
    message: expect.stringContaining('required'),
  })
})

test('a require of a module the host transformed throws LOADER_MODULE_HOST_FAILED', async () => {
  const root = writeTree({
    'host.mjs': HOST,
    'marked.ts': "export const soft: string = '__MARK__'\n",
    'entry.test.ts': "export { soft } from './marked.ts'\n",
    'late.test.cjs': "module.exports = require('./marked.ts')\n",
  })
  const loader = await createProjectLoader(root, config(root), neutralPolicy.module)
  const entry = loader.createFileRegistry(join(root, 'entry.test.ts'), { tier: 'registry' })
  expect((await entry.import<{ soft: string }>(join(root, 'entry.test.ts'))).soft).toBe('"marked"')
  const late = loader.createFileRegistry(join(root, 'late.test.cjs'), { tier: 'registry' })
  expect(() => late.require(join(root, 'late.test.cjs'))).toThrow(
    expect.objectContaining({
      code: 'LOADER_MODULE_HOST_FAILED',
      message: expect.stringMatching(/marked\.ts.*required/),
    }),
  )
})

test('a resolveId that rejects is LOADER_MODULE_HOST_FAILED naming the hook, the id and the importer, file after file', async () => {
  const root = writeTree({
    'host.mjs': FAILING_HOST,
    'entry.test.ts': "export * from 'virtual:boom'\n",
  })
  const loader = await createProjectLoader(root, config(root), neutralPolicy.module)
  const entry = join(root, 'entry.test.ts')
  for (let file = 0; file < 2; file++) {
    const registry = loader.createFileRegistry(entry, { tier: 'registry' })
    const error: unknown = await registry.import(entry).then(
      () => null,
      (thrown: unknown) => thrown,
    )
    expect(error).toMatchObject({
      code: 'LOADER_MODULE_HOST_FAILED',
      message: `resolveId failed for virtual:boom from ${entry}`,
      cause: expect.objectContaining({ message: 'resolveId broke' }),
    })
  }
})

test('a load that rejects is LOADER_MODULE_HOST_FAILED naming the hook, the id and the importer', async () => {
  const root = writeTree({
    'host.mjs': FAILING_HOST,
    'entry.test.ts': "export * from 'virtual:load-boom'\n",
  })
  const loader = await createProjectLoader(root, config(root), neutralPolicy.module)
  const entry = join(root, 'entry.test.ts')
  const registry = loader.createFileRegistry(entry, { tier: 'registry' })
  await expect(registry.import(entry)).rejects.toMatchObject({
    code: 'LOADER_MODULE_HOST_FAILED',
    message: `load failed for \0virtual:load-boom from ${entry}`,
    cause: expect.objectContaining({ message: 'load broke' }),
  })
})

test('an id with a query and a file behind it, which no load hook loads, reads the file', async () => {
  const root = writeTree({
    'host.mjs': FAILING_HOST,
    'data.ts': 'export const data: number = 7\n',
    'entry.test.ts': "export { data } from 'with-query'\n",
  })
  const loader = await createProjectLoader(root, config(root), neutralPolicy.module)
  const entry = join(root, 'entry.test.ts')
  const registry = loader.createFileRegistry(entry, { tier: 'registry' })
  expect((await registry.import<{ data: number }>(entry)).data).toBe(7)
})

test('a factory whose host has no resolveId, load or transform is LOADER_MODULE_HOST_FAILED', async () => {
  const root = writeTree({
    'host.mjs': 'export default async () => ({ resolveId: async () => null })\n',
  })
  await expect(createProjectLoader(root, config(root), neutralPolicy.module)).rejects.toMatchObject(
    { code: 'LOADER_MODULE_HOST_FAILED', message: expect.stringContaining('load') },
  )
})

// The runner's own load of a path the host declines prepares the named file, not its alias twin.
test("a runner path the host declines runs the named file with the host's transform", async () => {
  const root = writeTree({
    'host.mjs': `
export default async function factory() {
  return {
    async resolveId() { return null },
    async load() { return null },
    async transform(code, id) {
      return id.endsWith('/setup.mjs') ? { code: code.replace('__MARK__', '"marked"'), map: null } : null
    },
  }
}
`,
    'setup.mjs': 'export const which = __MARK__\n',
    'setup.mts': "export const which = 'mts'\n",
    'entry.test.ts': 'export {}\n',
  })
  const loader = await createProjectLoader(root, config(root), neutralPolicy.module)
  const entry = join(root, 'entry.test.ts')
  const registry = loader.createFileRegistry(entry, { tier: 'registry' })
  const setup = await registry.import<{ which: string }>(join(root, 'setup.mjs'))
  expect(setup.which).toBe('marked')
})
