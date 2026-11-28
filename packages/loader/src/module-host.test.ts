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
    fingerprint: 'fixture',
    async resolveId(specifier) {
      return specifier === 'virtual:answer'
        ? { type: 'virtual', id: '\\0virtual:answer', owner: 'vite-host' }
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
      fingerprint: 'fixture',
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
  await expect(registry.import(join(root, 'entry.test.ts'))).rejects.toThrow('the plugin broke')
})

test('a factory that throws rejects the loader with LOADER_MODULE_HOST_FAILED', async () => {
  const root = writeTree({ 'host.mjs': HOST })
  await expect(
    createProjectLoader(root, config(root, { fail: true }), neutralPolicy.module),
  ).rejects.toMatchObject({ code: 'LOADER_MODULE_HOST_FAILED' })
})
