import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { neutralPolicy } from '@provino/policy'
import type { SerializedLoaderConfig } from '@provino/types'
import { afterAll, test } from 'provino'
import { createProjectLoader } from './project.ts'

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function writeTree(files: Readonly<Record<string, string>>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-project-resolution-')))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

const CONFIG: SerializedLoaderConfig = {
  hoist: null,
  moduleScope: [],
  extensions: ['.js', '.cjs', '.json'],
  conditions: ['node'],
  tsconfig: false,
  mappers: [],
  typescript: 'oxc',
}

// T3.3: the resolver keys of the config reach the worker's resolver.
test('aliases, modulePaths, moduleDirectories and a custom resolver reach the resolver', async () => {
  const root = writeTree({
    'src/real.cjs': "exports.which = 'real'\n",
    'shared/found.cjs': "exports.which = 'shared'\n",
    'vendor/lib/index.cjs': "exports.which = 'vendor'\n",
    'resolver.cjs':
      "module.exports = (path, options) => path === 'custom' ? options.rootDir + '/src/real.cjs' : options.defaultResolver(path, options)\n",
    'entry.test.cjs': [
      "exports.aliased = require('@app/real').which",
      "exports.paths = require('found').which",
      "exports.dirs = require('lib').which",
      '',
    ].join('\n'),
    'custom.test.cjs': "exports.custom = require('custom').which\n",
  })
  const config: SerializedLoaderConfig = {
    ...CONFIG,
    aliases: [{ pattern: '^@app/(.*)$', targets: ['<rootDir>/src/$1.cjs'] }],
    modulePaths: [join(root, 'shared')],
    moduleDirectories: ['vendor'],
  }
  const loader = await createProjectLoader(root, config, neutralPolicy.module)
  const entry = join(root, 'entry.test.cjs')
  const required = loader
    .createFileRegistry(entry, { tier: 'registry' })
    .require<{ aliased: string; paths: string; dirs: string }>(entry)
  assert.deepEqual({ ...required }, { aliased: 'real', paths: 'shared', dirs: 'vendor' })

  const withResolver = await createProjectLoader(
    root,
    { ...CONFIG, resolver: { module: join(root, 'resolver.cjs'), export: 'default' } },
    neutralPolicy.module,
  )
  const custom = join(root, 'custom.test.cjs')
  const loaded = withResolver
    .createFileRegistry(custom, { tier: 'registry' })
    .require<{ custom: string }>(custom)
  assert.equal(loaded.custom, 'real')
})

// A name-mapper miss is worded by the policy's `mapperMiss` behaviour, handed the structured miss;
// the loader lays no text out itself. With none, the miss is a plain not-found.
test('a name-mapper miss is worded by the policy`s mapperMiss, else it is a not-found', async () => {
  const root = writeTree({
    'entry.test.cjs': "require('@app/missing')\n",
    'resolver.cjs': 'module.exports = (path, options) => options.defaultResolver(path, options)\n',
  })
  const config: SerializedLoaderConfig = {
    ...CONFIG,
    aliases: [{ pattern: '^@app/(.*)$', targets: ['<rootDir>/a/$1', '<rootDir>/b/$1'] }],
    resolver: { module: join(root, 'resolver.cjs'), export: 'default' },
  }
  const entry = join(root, 'entry.test.cjs')
  const load = async (module: typeof neutralPolicy.module): Promise<string> => {
    const loader = await createProjectLoader(root, config, module)
    try {
      loader.createFileRegistry(entry, { tier: 'registry' }).require(entry)
    } catch (error) {
      return (error as Error).message.replaceAll(root, '<root>')
    }
    return 'did not throw'
  }
  const worded = await load({
    ...neutralPolicy.module,
    mapperMiss: ({ specifier, rule, declared, tried, resolver }) =>
      JSON.stringify({ specifier, rule, declared, tried, resolver }),
  })
  assert.deepEqual(JSON.parse(worded), {
    specifier: '@app/missing',
    rule: '/^@app\\/(.*)$/',
    declared: ['<root>/a/$1', '<root>/b/$1'],
    tried: ['<root>/a/missing', '<root>/b/missing'],
    resolver: join(root, 'resolver.cjs').replaceAll(root, '<root>'),
  })
  assert.match(await load(neutralPolicy.module), /^Cannot find module '@app\/missing'/)
})

// Jest's custom `resolver` is a function, or an object with `sync` and/or `async`, as the module
// itself or as an ES module's `default`; an ES module may expose `sync` as a named export
// (jest-resolve `toResolver`, `findNodeModule`).
const BODY =
  "{ return path === 'custom' ? options.rootDir + '/src/real.cjs' : options.defaultResolver(path, options) }"
const ARROW = `(path, options) => ${BODY}`

test.each([
  ['named sync export', `export function sync(path, options) ${BODY}\n`, 'real'],
  ['default export of a function', `export default ${ARROW}\n`, 'real'],
  ['default export of an object with sync', `export default { sync: ${ARROW} }\n`, 'real'],
  [
    'async-only named export, which the sync path ignores',
    `export async function async(path, options) ${BODY}\n`,
    'miss',
  ],
] as const)('a resolver module with a %s', async (_name, source, expected) => {
  const root = writeTree({
    'src/real.cjs': "exports.which = 'real'\n",
    'resolver.mjs': source,
    'custom.test.cjs': "exports.custom = require('custom').which\n",
  })
  const loader = await createProjectLoader(
    root,
    { ...CONFIG, resolver: { module: join(root, 'resolver.mjs'), export: 'default' } },
    neutralPolicy.module,
  )
  const custom = join(root, 'custom.test.cjs')
  const load = (): string =>
    loader.createFileRegistry(custom, { tier: 'registry' }).require<{ custom: string }>(custom)
      .custom
  if (expected === 'miss') assert.throws(load, /Cannot find module 'custom'/)
  else assert.equal(load(), expected)
})
