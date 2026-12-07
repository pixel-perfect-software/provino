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

// A name-mapping rule reaches the requests of a package Node would load itself
// (`ModulePolicy.mappersReachShared`): such a package is inlined from its first load, so it gets
// the mapped copy the file gets; a rule that sends a name where Node would go anyway inlines nothing.
function mappedTree(): string {
  const pkg = (name: string): string => JSON.stringify({ name, version: '1.0.0', main: 'index.js' })
  return writeTree({
    'node_modules/tiny/package.json': pkg('tiny'),
    'node_modules/tiny/index.js': "exports.version = 'hoisted'\n",
    'node_modules/tiny-mapped/package.json': pkg('tiny-mapped'),
    'node_modules/tiny-mapped/index.js': "exports.version = 'mapped'\n",
    'node_modules/tiny-consumer/package.json': pkg('tiny-consumer'),
    'node_modules/tiny-consumer/index.js': "exports.tiny = require('tiny')\n",
    'node_modules/tiny-outer/package.json': pkg('tiny-outer'),
    'node_modules/tiny-outer/index.js': "exports.tiny = require('tiny-consumer').tiny\n",
    'node_modules/same/package.json': pkg('same'),
    'node_modules/same/index.js': 'exports.token = {}\n',
    'node_modules/same-consumer/package.json': pkg('same-consumer'),
    'node_modules/same-consumer/index.js': "exports.same = require('same')\n",
    'entry.test.cjs': [
      "exports.tiny = require('tiny')",
      "exports.consumer = require('tiny-consumer')",
      "exports.outer = require('tiny-outer')",
      "exports.sameConsumer = require('same-consumer')",
      '',
    ].join('\n'),
  })
}

interface MappedEntry {
  readonly tiny: { readonly version: string }
  readonly consumer: { readonly tiny: { readonly version: string } }
  readonly outer: { readonly tiny: { readonly version: string } }
  readonly sameConsumer: { readonly same: unknown }
}

const MAPPED_ALIASES = [
  { pattern: '^tiny$', targets: ['tiny-mapped'] },
  { pattern: '^same$', targets: ['<rootDir>/node_modules/same'] },
]

test('a package that requires a mapped name gets the mapped copy from the first file', async () => {
  const root = mappedTree()
  const loader = await createProjectLoader(
    root,
    { ...CONFIG, aliases: MAPPED_ALIASES },
    neutralPolicy.module,
  )
  const entry = join(root, 'entry.test.cjs')
  const first = loader.createFileRegistry(entry, { tier: 'registry' }).require<MappedEntry>(entry)
  assert.equal(first.tiny.version, 'mapped')
  assert.equal(first.consumer.tiny, first.tiny)
  assert.equal(first.outer.tiny, first.tiny)
  // A rule that sends `same` to the file Node loads anyway leaves its importer shared.
  const second = loader.createFileRegistry(entry, { tier: 'registry' }).require<MappedEntry>(entry)
  assert.equal(second.sameConsumer, first.sameConsumer)
  assert.notEqual(second.consumer, first.consumer)
  assert.equal(second.consumer.tiny, second.tiny)
})

test('with mappersReachShared off, a package Node loads resolves its requests without the rules', async () => {
  const root = mappedTree()
  const loader = await createProjectLoader(
    root,
    { ...CONFIG, aliases: MAPPED_ALIASES },
    { ...neutralPolicy.module, mappersReachShared: false },
  )
  const entry = join(root, 'entry.test.cjs')
  const loaded = loader.createFileRegistry(entry, { tier: 'registry' }).require<MappedEntry>(entry)
  assert.equal(loaded.tiny.version, 'mapped')
  assert.equal(loaded.consumer.tiny.version, 'hoisted')
})

// On the ES-module path under Node's interop the shared externals an ES module imports are preloaded
// with a native `import()`: one the rules reach is inlined before that, so Node never loads it.
const NODE_INTEROP = { ...neutralPolicy.module, interopDefault: 'node' as const }

test('an ES module that imports a package requiring a mapped name Node cannot find gets the mapped copy', async () => {
  const pkg = (name: string): string => JSON.stringify({ name, version: '1.0.0', main: 'index.js' })
  const root = writeTree({
    'node_modules/tiny-mapped/package.json': pkg('tiny-mapped'),
    'node_modules/tiny-mapped/index.js': "exports.version = 'mapped'\n",
    'node_modules/tiny-consumer/package.json': pkg('tiny-consumer'),
    'node_modules/tiny-consumer/index.js': "exports.tiny = require('tiny')\n",
    'entry.test.mjs':
      "import consumer from 'tiny-consumer'\nexport const version = consumer.tiny.version\n",
  })
  const loader = await createProjectLoader(
    root,
    { ...CONFIG, aliases: [{ pattern: '^tiny$', targets: ['tiny-mapped'] }] },
    NODE_INTEROP,
  )
  const entry = join(root, 'entry.test.mjs')
  const loaded = await loader
    .createFileRegistry(entry, { tier: 'registry' })
    .import<{ readonly version: string }>(entry)
  assert.equal(loaded.version, 'mapped')
})

test('an ES module that imports a package requiring a mapped name never evaluates the unmapped copy', async () => {
  const pkg = (name: string): string => JSON.stringify({ name, version: '1.0.0', main: 'index.js' })
  const counter = '__provinoMappedReachUnmappedEvaluations'
  const root = writeTree({
    'node_modules/tiny/package.json': pkg('tiny'),
    'node_modules/tiny/index.js': `globalThis.${counter} = (globalThis.${counter} ?? 0) + 1\nexports.version = 'hoisted'\n`,
    'node_modules/tiny-mapped/package.json': pkg('tiny-mapped'),
    'node_modules/tiny-mapped/index.js': "exports.version = 'mapped'\n",
    'node_modules/tiny-consumer/package.json': pkg('tiny-consumer'),
    'node_modules/tiny-consumer/index.js': "exports.tiny = require('tiny')\n",
    'entry.test.mjs': [
      "import consumer from 'tiny-consumer'",
      "import tiny from 'tiny'",
      'export const version = consumer.tiny.version',
      'export const same = consumer.tiny === tiny',
      '',
    ].join('\n'),
  })
  const loader = await createProjectLoader(
    root,
    { ...CONFIG, aliases: [{ pattern: '^tiny$', targets: ['tiny-mapped'] }] },
    NODE_INTEROP,
  )
  const entry = join(root, 'entry.test.mjs')
  const loaded = await loader
    .createFileRegistry(entry, { tier: 'registry' })
    .import<{ readonly version: string; readonly same: boolean }>(entry)
  assert.equal(loaded.version, 'mapped')
  assert.equal(loaded.same, true)
  assert.equal((globalThis as Record<string, unknown>)[counter], undefined)
})

// An `import` edge is compared with Node's `import` resolution, not `require`'s: a rule that sends a
// dual package to its CommonJS file sends an ES module's import elsewhere than Node's import entry.
test('a rule that maps a dual package to its require entry reaches a package that imports it', async () => {
  const root = writeTree({
    'node_modules/dual/package.json': JSON.stringify({
      name: 'dual',
      version: '1.0.0',
      exports: { import: './index.mjs', require: './index.cjs' },
    }),
    'node_modules/dual/index.cjs': "exports.id = {}\nexports.kind = 'cjs'\n",
    'node_modules/dual/index.mjs': "export const id = {}\nexport const kind = 'esm'\n",
    'node_modules/esm-user/package.json': JSON.stringify({
      name: 'esm-user',
      version: '1.0.0',
      type: 'module',
      exports: './index.js',
    }),
    'node_modules/esm-user/index.js': "import * as dual from 'dual'\nexport const id = dual.id\n",
    'entry.test.mjs': [
      "import { id as theirs } from 'esm-user'",
      "import * as dual from 'dual'",
      'export const kind = dual.kind',
      'export const same = theirs === dual.id',
      '',
    ].join('\n'),
  })
  const loader = await createProjectLoader(
    root,
    {
      ...CONFIG,
      aliases: [{ pattern: '^dual$', targets: ['<rootDir>/node_modules/dual/index.cjs'] }],
    },
    NODE_INTEROP,
  )
  const entry = join(root, 'entry.test.mjs')
  const loaded = await loader
    .createFileRegistry(entry, { tier: 'registry' })
    .import<{ readonly kind: string; readonly same: boolean }>(entry)
  assert.equal(loaded.kind, 'cjs')
  assert.equal(loaded.same, true)
})

// The package a rule maps to is evaluated per file too (`ModulePolicy.mappersReachShared`): a
// package that requires the mapped name is inlined, so it is evaluated again in every file, and a
// target left shared would keep what the first file's copy wrote into it.
function mappedStoreTree(): string {
  const pkg = (name: string, main = 'index.js'): string =>
    JSON.stringify({ name, version: '1.0.0', main })
  return writeTree({
    'node_modules/store/package.json': pkg('store'),
    'node_modules/store/index.js': "exports.copy = 'hoisted'\nexports.registry = new Map()\n",
    'node_modules/store-mapped/package.json': pkg('store-mapped'),
    'node_modules/store-mapped/index.js': [
      "const state = require('./state.js')",
      "const dep = require('store-dep')",
      "exports.copy = 'mapped'",
      'exports.registry = state.registry',
      'exports.next = () => ++state.count',
      'exports.depNext = () => dep.next()',
      '',
    ].join('\n'),
    'node_modules/store-mapped/state.js': 'exports.count = 0\nexports.registry = new Map()\n',
    'node_modules/store-dep/package.json': pkg('store-dep'),
    'node_modules/store-dep/index.js': 'let calls = 0\nexports.next = () => ++calls\n',
    'node_modules/store-user/package.json': pkg('store-user'),
    'node_modules/store-user/index.js': [
      "const store = require('store')",
      "store.registry.set('user', (store.registry.get('user') ?? 0) + 1)",
      'exports.store = store',
      '',
    ].join('\n'),
    'entry.test.cjs': [
      "const store = require('store')",
      "const user = require('store-user')",
      'exports.store = store',
      'exports.user = user',
      'exports.count = store.next()',
      'exports.dep = store.depNext()',
      "exports.registered = store.registry.get('user')",
      '',
    ].join('\n'),
  })
}

interface StoreEntry {
  readonly store: { readonly copy: string }
  readonly user: { readonly store: unknown }
  readonly count: number
  readonly dep: number
  readonly registered: number
}

const STORE_ALIASES = [{ pattern: '^store$', targets: ['store-mapped'] }]

test('the package a rule maps to is evaluated per file, with its own files and, from the second file, a dependency only it imports', async () => {
  const root = mappedStoreTree()
  const loader = await createProjectLoader(
    root,
    { ...CONFIG, aliases: STORE_ALIASES },
    { ...neutralPolicy.module, reevaluateHookingExternals: true },
  )
  const entry = join(root, 'entry.test.cjs')
  const run = (): StoreEntry =>
    loader.createFileRegistry(entry, { tier: 'registry' }).require<StoreEntry>(entry)
  const first = run()
  assert.equal(first.store.copy, 'mapped')
  assert.equal(first.user.store, first.store)
  assert.deepEqual([first.count, first.dep, first.registered], [1, 1, 1])
  const second = run()
  assert.notEqual(second.store, first.store)
  assert.equal(second.user.store, second.store)
  assert.deepEqual([second.count, second.dep, second.registered], [1, 1, 1])
  const third = run()
  assert.deepEqual([third.count, third.dep, third.registered], [1, 1, 1])
})

test('without externals evaluated per file, the package a rule maps to stays shared', async () => {
  const root = mappedStoreTree()
  const loader = await createProjectLoader(
    root,
    { ...CONFIG, aliases: STORE_ALIASES },
    neutralPolicy.module,
  )
  const entry = join(root, 'entry.test.cjs')
  const run = (): StoreEntry =>
    loader.createFileRegistry(entry, { tier: 'registry' }).require<StoreEntry>(entry)
  const first = run()
  const second = run()
  assert.equal(second.store, first.store)
  assert.deepEqual([second.count, second.dep, second.registered], [2, 2, 2])
})

test('with mappersReachShared off, the package a rule maps to stays shared', async () => {
  const root = mappedStoreTree()
  const loader = await createProjectLoader(
    root,
    { ...CONFIG, aliases: STORE_ALIASES },
    { ...neutralPolicy.module, mappersReachShared: false, reevaluateHookingExternals: true },
  )
  const entry = join(root, 'entry.test.cjs')
  const run = (): { readonly store: unknown; readonly count: number } =>
    loader.createFileRegistry(entry, { tier: 'registry' }).require(entry)
  const first = run()
  const second = run()
  assert.equal(second.store, first.store)
  assert.equal(second.count, 2)
})
// A "dedupe" rule (`^react$` to the root copy) beside one importer with a nested copy of its own:
// under the neutral value (no `reevaluate…` key) a package Node loads keeps Node's copy, so the
// rule's target stays shared too. Per file it would be a second React beside the one `react-dom`
// requires natively (an "Invalid hook call"), and which file saw which depended on file order.
function dedupeTree(): string {
  const pkg = (name: string): string => JSON.stringify({ name, version: '1.0.0', main: 'index.js' })
  const render =
    "const dom = require('react-dom')\nconst React = require('react')\n" +
    "exports.out = dom.render(() => React.state.dispatcher ?? 'Invalid hook call')\n" +
    'exports.same = [dom.React === React]\n'
  return writeTree({
    'node_modules/react/package.json': pkg('react'),
    'node_modules/react/index.js': 'exports.state = { dispatcher: null }\n',
    'node_modules/react-dom/package.json': pkg('react-dom'),
    'node_modules/react-dom/index.js':
      "const React = require('react')\nexports.React = React\n" +
      "exports.render = (fn) => { React.state.dispatcher = 'set'; try { return fn() } finally { React.state.dispatcher = null } }\n",
    'packages/ui/node_modules/react/package.json': pkg('react'),
    'packages/ui/node_modules/react/index.js': 'exports.state = { dispatcher: null }\n',
    'packages/ui/index.cjs':
      "const React = require('react')\nexports.React = React\nexports.Button = () => React.state.dispatcher ?? 'Invalid hook call'\n",
    'a.test.cjs':
      "const ui = require('./packages/ui/index.cjs')\nconst dom = require('react-dom')\nconst React = require('react')\n" +
      'exports.out = dom.render(ui.Button)\nexports.same = [ui.React === React, dom.React === React]\n',
    'b.test.cjs': render,
    'c.test.cjs': render,
  })
}

test('under the neutral value a dedupe rule keeps its target shared with the importers Node loads', async () => {
  const root = dedupeTree()
  const loader = await createProjectLoader(
    root,
    { ...CONFIG, aliases: [{ pattern: '^react$', targets: ['<rootDir>/node_modules/react'] }] },
    neutralPolicy.module,
  )
  for (const name of ['a.test.cjs', 'b.test.cjs', 'c.test.cjs']) {
    const file = join(root, name)
    const loaded = loader
      .createFileRegistry(file, { tier: 'registry' })
      .require<{ out: string; same: boolean[] }>(file)
    assert.notEqual(loaded.out, 'Invalid hook call', name)
    assert.deepEqual(loaded.same, name === 'a.test.cjs' ? [true, true] : [true], name)
  }
})

// A path the runner hands the loader (a test file, a setup file) names a file that exists: it loads
// as itself, never through the extension alias that sends `.cjs` to a `.cts` beside it.
test('a runner path loads as itself, not through the extension alias', async () => {
  const root = writeTree({
    'a.test.cjs': "exports.which = 'cjs'\n",
    'a.test.cts': "exports.which = 'cts'\n",
    'setup.mjs': "export const which = 'mjs'\n",
    'setup.mts': "export const which = 'mts'\n",
    'imports.test.cjs': "exports.which = require('./a.test.cjs').which\n",
  })
  const loader = await createProjectLoader(root, CONFIG, neutralPolicy.module)
  const entry = join(root, 'a.test.cjs')
  const registry = loader.createFileRegistry(entry, { tier: 'registry' })
  assert.equal((await registry.import<{ which: string }>(entry)).which, 'cjs')
  const sync = loader.createFileRegistry(entry, { tier: 'registry' })
  assert.equal(sync.require<{ which: string }>(entry).which, 'cjs')
  const setup = join(root, 'setup.mjs')
  const withSetup = loader.createFileRegistry(entry, { tier: 'registry' })
  assert.equal((await withSetup.import<{ which: string }>(setup)).which, 'mjs')
  // An import inside a file keeps the alias, as before.
  const importer = join(root, 'imports.test.cjs')
  const nested = loader
    .createFileRegistry(importer, { tier: 'registry' })
    .require<{ which: string }>(importer)
  assert.equal(nested.which, 'cts')
})
