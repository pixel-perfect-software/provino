import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { ModuleMapper, ResolveContext } from '@provino/types'
import { ResolverFactory } from 'oxc-resolver'
import { afterAll, test } from 'provino'
import { createResolver } from './resolver.ts'

const EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json']
const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

/** Writes a file tree into a fresh temp dir and returns its real path. */
function writeTree(files: Readonly<Record<string, string>>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-resolver-')))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

function context(importer: string, kind: ResolveContext['kind'] = 'import'): ResolveContext {
  return { importer, kind, conditions: ['node'] }
}

test('tsconfig paths, project references and .js → .ts resolve together', () => {
  // A solution-style root tsconfig points at a project that isn't auto-discovered by name, so
  // the paths only apply if `references` is followed.
  const root = writeTree({
    'tsconfig.json': JSON.stringify({ files: [], references: [{ path: './tsconfig.app.json' }] }),
    'tsconfig.app.json': JSON.stringify({
      compilerOptions: { paths: { '@lib/*': ['./app/src/lib/*'] } },
      include: ['app/src'],
    }),
    'app/src/main.ts': "import { util } from '@lib/util.js'\nimport Comp from './comp.js'\n",
    'app/src/lib/util.ts': 'export const util = 1\n',
    'app/src/comp.tsx': 'export default function Comp() { return null }\n',
    'scripts/outside.ts': '',
  })
  const resolver = createResolver({ root, mappers: [], extensions: EXTENSIONS })
  const importer = join(root, 'app/src/main.ts')

  const util = resolver.resolve('@lib/util.js', context(importer))
  assert.equal(util.type, 'file')
  assert.equal(util.type === 'file' && util.path, join(root, 'app/src/lib/util.ts'))
  const comp = resolver.resolve('./comp.js', context(importer))
  assert.equal(comp.type === 'file' && comp.path, join(root, 'app/src/comp.tsx'))
  // A file outside the referenced project doesn't get its paths.
  const outside = resolver.resolve('@lib/util.js', context(join(root, 'scripts/outside.ts')))
  assert.equal(outside.type, 'not-found')
})

test('tsconfig: false skips paths', () => {
  const root = writeTree({
    'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@lib/*': ['./lib/*'] } } }),
    'lib/util.ts': 'export {}\n',
    'main.ts': '',
  })
  const off = createResolver({ root, mappers: [], extensions: EXTENSIONS, tsconfig: false })
  assert.equal(off.resolve('@lib/util.js', context(join(root, 'main.ts'))).type, 'not-found')
  const on = createResolver({ root, mappers: [], extensions: EXTENSIONS })
  assert.equal(on.resolve('@lib/util.js', context(join(root, 'main.ts'))).type, 'file')
})

test('builtins resolve to node: ids, with or without the prefix', () => {
  const root = writeTree({ 'main.ts': '' })
  const resolver = createResolver({ root, mappers: [], extensions: EXTENSIONS })
  for (const specifier of ['fs', 'node:fs', 'fs/promises']) {
    const result = resolver.resolve(specifier, context(join(root, 'main.ts')))
    assert.deepEqual(
      result,
      { type: 'builtin', id: specifier === 'fs/promises' ? 'node:fs/promises' : 'node:fs' },
      specifier,
    )
  }
})

test('the call kind picks the export condition, and the module type becomes the format', () => {
  const root = writeTree({
    'main.ts': '',
    'node_modules/dual/package.json': JSON.stringify({
      name: 'dual',
      exports: { '.': { import: './esm.mjs', require: './cjs.cjs' }, './data': './data.json' },
    }),
    'node_modules/dual/esm.mjs': 'export default 1\n',
    'node_modules/dual/cjs.cjs': 'module.exports = 1\n',
    'node_modules/dual/data.json': '{}\n',
  })
  const resolver = createResolver({ root, mappers: [], extensions: EXTENSIONS })
  const importer = join(root, 'main.ts')
  const pkg = join(root, 'node_modules/dual')

  const imported = resolver.resolve('dual', context(importer, 'import'))
  assert.deepEqual(imported, {
    type: 'file',
    path: join(pkg, 'esm.mjs'),
    format: 'esm',
    packageJson: join(pkg, 'package.json'),
    mappedBy: null,
  })
  const required = resolver.resolve('dual', context(importer, 'require'))
  assert.equal(required.type === 'file' && required.path, join(pkg, 'cjs.cjs'))
  assert.equal(required.type === 'file' && required.format, 'cjs')
  const dynamic = resolver.resolve('dual', context(importer, 'dynamic-import'))
  assert.equal(dynamic.type === 'file' && dynamic.path, join(pkg, 'esm.mjs'))
  const json = resolver.resolve('dual/data', context(importer))
  assert.equal(json.type === 'file' && json.format, 'json')
})

test('a miss reports the specifier and importer', () => {
  const root = writeTree({ 'main.ts': '' })
  const resolver = createResolver({ root, mappers: [], extensions: EXTENSIONS })
  const importer = join(root, 'main.ts')
  assert.deepEqual(resolver.resolve('./missing.js', context(importer)), {
    type: 'not-found',
    specifier: './missing.js',
    importer,
    tried: [],
    mappedBy: null,
  })
})

test('mappers run first: the first hit wins, its candidates are tried in order', () => {
  const root = writeTree({ 'main.ts': '', 'b.ts': 'export {}\n', 'c.ts': 'export {}\n' })
  const importer = join(root, 'main.ts')
  const toB: ModuleMapper = {
    id: 'to-b',
    map: (specifier) =>
      specifier === 'virtual'
        ? { candidates: ['./missing.ts', './b.ts'], onMiss: 'error', rule: '^virtual$' }
        : null,
  }
  const toC: ModuleMapper = {
    id: 'to-c',
    map: () => ({ candidates: ['./c.ts'], onMiss: 'error', rule: '.*' }),
  }
  const resolver = createResolver({ root, mappers: [toB, toC], extensions: EXTENSIONS })
  const hit = resolver.resolve('virtual', context(importer))
  assert.equal(hit.type === 'file' && hit.path, join(root, 'b.ts'))
  assert.equal(hit.type === 'file' && hit.mappedBy, '^virtual$')
  // `to-b` passes, so `to-c` maps everything else.
  const other = resolver.resolve('anything', context(importer))
  assert.equal(other.type === 'file' && other.path, join(root, 'c.ts'))
})

test("a mapper miss is an error with onMiss 'error' and falls through with 'continue'", () => {
  const root = writeTree({ 'main.ts': '', 'real.ts': 'export {}\n' })
  const importer = join(root, 'main.ts')
  const mapper = (onMiss: 'error' | 'continue'): ModuleMapper => ({
    id: onMiss,
    map: (specifier) =>
      specifier === './real.js' ? { candidates: ['./nowhere.ts'], onMiss, rule: 'real' } : null,
  })
  const strict = createResolver({ root, mappers: [mapper('error')], extensions: EXTENSIONS })
  assert.deepEqual(strict.resolve('./real.js', context(importer)), {
    type: 'not-found',
    specifier: './real.js',
    importer,
    tried: ['./nowhere.ts'],
    mappedBy: 'real',
  })
  const loose = createResolver({ root, mappers: [mapper('continue')], extensions: EXTENSIONS })
  const result = loose.resolve('./real.js', context(importer))
  assert.equal(result.type === 'file' && result.path, join(root, 'real.ts'))
})

test('invalidate drops cached misses', () => {
  const root = writeTree({ 'main.ts': '' })
  const resolver = createResolver({ root, mappers: [], extensions: EXTENSIONS })
  const importer = join(root, 'main.ts')
  assert.equal(resolver.resolve('./late.js', context(importer)).type, 'not-found')
  writeFileSync(join(root, 'late.ts'), 'export {}\n')
  resolver.invalidate([join(root, 'late.ts')])
  assert.equal(resolver.resolve('./late.js', context(importer)).type, 'file')
})

test('the fingerprint changes with the options', () => {
  const root = writeTree({ 'main.ts': '' })
  const a = createResolver({ root, mappers: [], extensions: EXTENSIONS })
  const b = createResolver({ root, mappers: [], extensions: EXTENSIONS })
  const c = createResolver({ root, mappers: [], extensions: ['.js'] })
  assert.equal(a.fingerprint, b.fingerprint)
  assert.notEqual(a.fingerprint, c.fingerprint)
  assert.match(a.fingerprint, /^[0-9a-f]{64}$/)
})

test('platforms: every extension with each platform in order, then the plain ones', () => {
  const root = writeTree({
    'x.ios.js': '',
    'x.native.ts': '',
    'x.ts': '',
    'y.native.js': '',
    'y.ts': '',
    'z.android.ts': '',
    'z.ts': '',
    'only.native.ts': '',
    'dir/index.ios.js': '',
    'dir/index.ts': '',
    'main.ts': '',
  })
  const importer = join(root, 'main.ts')
  const resolver = createResolver({
    root,
    mappers: [],
    extensions: EXTENSIONS,
    platforms: ['ios', 'native'],
  })
  const path = (specifier: string): string | false => {
    const result = resolver.resolve(specifier, context(importer, 'require'))
    return result.type === 'file' && result.path
  }
  // `.ios.js` is the last of the `.ios` extensions here and still beats the plain `.ts`.
  assert.equal(path('./x'), join(root, 'x.ios.js'))
  assert.equal(path('./y'), join(root, 'y.native.js'))
  assert.equal(path('./z'), join(root, 'z.ts'))
  assert.equal(path('./only'), join(root, 'only.native.ts'))
  assert.equal(path('./x.ts'), join(root, 'x.ts'))
  assert.equal(path('./dir'), join(root, 'dir/index.ios.js'))

  const plain = createResolver({ root, mappers: [], extensions: EXTENSIONS })
  const found = plain.resolve('./x', context(importer, 'require'))
  assert.equal(found.type === 'file' && found.path, join(root, 'x.ts'))
  assert.notEqual(plain.fingerprint, resolver.fingerprint)
  // An empty list is no platforms: the same options, so the same fingerprint.
  const empty = createResolver({ root, mappers: [], extensions: EXTENSIONS, platforms: [] })
  assert.equal(empty.fingerprint, plain.fingerprint)
})

test('platforms: a custom resolver is handed the platform extensions first, as jest-resolve hands them', () => {
  const root = writeTree({ 'main.ts': '' })
  let seen: readonly string[] | undefined
  const resolver = createResolver({
    root,
    mappers: [],
    extensions: ['.js', '.ts'],
    platforms: ['ios', 'native'],
    custom: (_path, options) => {
      seen = options.extensions
      return join(root, 'main.ts')
    },
  })
  resolver.resolve('./anything', context(join(root, 'main.ts')))
  assert.deepEqual(seen, ['.ios.js', '.ios.ts', '.native.js', '.native.ts', '.js', '.ts'])
})

test('fromDirectory: the lookup starts in that directory, skips the mappers, and lookupPaths replace modulePaths', () => {
  const root = writeTree({
    'app/main.ts': '',
    'store/node_modules/hidden/index.js': '',
    'store/jest/package.json': '{}',
    'config/tsconfig.json': '{}',
    'vendor/self-pkg/index.js': '',
    'mapped.ts': '',
  })
  const mapper: ModuleMapper = {
    id: 'map',
    map: (specifier) =>
      specifier === 'hidden'
        ? { candidates: [join(root, 'mapped.ts')], onMiss: 'error', rule: 'hidden' }
        : null,
  }
  const resolver = createResolver({ root, mappers: [mapper], extensions: EXTENSIONS })
  const importer = join(root, 'app/main.ts')
  const from = (fromDirectory: string, lookupPaths?: readonly string[]): ResolveContext => ({
    ...context(importer, 'require'),
    fromDirectory,
    ...(lookupPaths === undefined ? {} : { lookupPaths }),
  })
  const pathOf = (result: ReturnType<typeof resolver.resolve>) =>
    result.type === 'file' ? result.path : result.type

  // Without it the mapper answers; from a directory it is skipped and the walk starts there.
  assert.equal(
    pathOf(resolver.resolve('hidden', context(importer, 'require'))),
    join(root, 'mapped.ts'),
  )
  assert.equal(
    pathOf(resolver.resolve('hidden', from(join(root, 'store/jest')))),
    join(root, 'store/node_modules/hidden/index.js'),
  )
  assert.equal(
    pathOf(resolver.resolve('./tsconfig.json', from(join(root, 'config')))),
    join(root, 'config/tsconfig.json'),
  )
  // A bare name in the directory itself is found only when the directory is a lookup path.
  assert.equal(pathOf(resolver.resolve('self-pkg', from(join(root, 'vendor')))), 'not-found')
  assert.equal(
    pathOf(resolver.resolve('self-pkg', from(join(root, 'vendor'), [join(root, 'vendor')]))),
    join(root, 'vendor/self-pkg/index.js'),
  )
  const miss = resolver.resolve('nowhere', from(join(root, 'vendor'), [join(root, 'vendor')]))
  assert.equal(miss.type === 'not-found' && miss.importer, importer)
})

test('fromDirectory: a custom resolver gets the directory as basedir and lookupPaths as paths', () => {
  const root = writeTree({ 'app/main.ts': '', 'lib/x.ts': '' })
  const seen: { basedir: string; paths: readonly string[] | undefined }[] = []
  const resolver = createResolver({
    root,
    mappers: [],
    extensions: EXTENSIONS,
    modulePaths: [join(root, 'configured')],
    custom: (path, options) => {
      seen.push({ basedir: options.basedir, paths: options.paths })
      return options.defaultResolver(path, options)
    },
  })
  const importer = join(root, 'app/main.ts')
  const result = resolver.resolve('./x.ts', {
    ...context(importer, 'require'),
    fromDirectory: join(root, 'lib'),
    lookupPaths: [join(root, 'lib')],
  })
  assert.equal(result.type === 'file' && result.path, join(root, 'lib/x.ts'))
  resolver.resolve('./main.ts', context(importer, 'require'))
  assert.deepEqual(seen, [
    { basedir: join(root, 'lib'), paths: [join(root, 'lib')] },
    { basedir: join(root, 'app'), paths: [join(root, 'configured')] },
  ])
})

test('lookupPaths: a clone is made only after the walk up misses, and only the last few lists keep one', () => {
  const root = writeTree({ 'app/main.ts': '', 'node_modules/near/index.js': '' })
  const resolver = createResolver({ root, mappers: [], extensions: EXTENSIONS })
  const importer = join(root, 'app/main.ts')
  const lookup = (name: string, directory: string): ReturnType<typeof resolver.resolve> =>
    resolver.resolve(name, {
      ...context(importer, 'require'),
      fromDirectory: directory,
      lookupPaths: [directory],
    })
  const original = ResolverFactory.prototype.cloneWithOptions
  let clones = 0
  ResolverFactory.prototype.cloneWithOptions = function (
    ...args: Parameters<typeof original>
  ): ReturnType<typeof original> {
    clones += 1
    return original.apply(this, args)
  }
  try {
    // The walk up finds it: no clone is made for the list, however many lists there are.
    for (let i = 0; i < 40; i += 1) assert.equal(lookup('near', join(root, `d${i}`)).type, 'file')
    const found = clones
    // A miss asks the list's clone, which is kept for a while and then dropped.
    for (let i = 0; i < 40; i += 1)
      assert.equal(lookup('nowhere', join(root, `d${i}`)).type, 'not-found')
    const afterMisses = clones
    assert.ok(
      afterMisses - found <= 40 * 2,
      'at most a list clone and its condition clone per miss',
    )
    lookup('nowhere', join(root, 'd39'))
    assert.equal(clones, afterMisses, 'the latest list is kept')
    lookup('nowhere', join(root, 'd0'))
    assert.ok(clones > afterMisses, 'the first list was dropped once many others came after it')
  } finally {
    ResolverFactory.prototype.cloneWithOptions = original
  }
})

test('fallbackPackages: name/rest misses, then resolves from the package directory, ignoring its exports', () => {
  const root = writeTree({
    'node_modules/foo/package.json': JSON.stringify({
      name: 'foo',
      exports: { '.': './index.js' },
    }),
    'node_modules/foo/index.js': '',
    'packages/foo/package.json': JSON.stringify({ name: 'foo', exports: { '.': './index.js' } }),
    'packages/foo/index.js': '',
    'packages/foo/extra.js': '',
    'packages/foo/lib/deep.js': '',
    'packages/bar/package.json': JSON.stringify({ name: 'bar', main: './lib/main.js' }),
    'packages/bar/lib/main.js': '',
    'packages/baz/extra.js': '',
    'src/a.js': '',
  })
  const importer = join(root, 'src/a.js')
  const fallbackPackages = {
    foo: join(root, 'packages/foo'),
    bar: join(root, 'packages/bar'),
    '@scope/baz': join(root, 'packages/baz'),
  }
  const plain = createResolver({ root, mappers: [], extensions: EXTENSIONS })
  const resolver = createResolver({ root, mappers: [], extensions: EXTENSIONS, fallbackPackages })
  const path = (specifier: string, at = resolver) => {
    const result = at.resolve(specifier, context(importer, 'require'))
    return result.type === 'file' ? result.path : result.type
  }
  // Without the map the subpath the exports leave out is a miss.
  assert.equal(path('foo/extra', plain), 'not-found')
  // A hit keeps normal resolution's answer: the installed copy.
  assert.equal(path('foo'), join(root, 'node_modules/foo/index.js'))
  assert.equal(path('foo/extra'), join(root, 'packages/foo/extra.js'))
  assert.equal(path('foo/lib/deep'), join(root, 'packages/foo/lib/deep.js'))
  // A name installed nowhere: the directory itself, through its main.
  assert.equal(path('bar'), join(root, 'packages/bar/lib/main.js'))
  assert.equal(path('bar/missing'), 'not-found')
  // Only the first segment is looked up, so a scoped name never falls back.
  assert.equal(path('@scope/baz/extra'), 'not-found')
  // A relative miss is left alone.
  assert.equal(path('./foo/extra'), 'not-found')
  // The miss reported is the specifier's own.
  const missed = resolver.resolve('bar/missing', context(importer))
  assert.equal(missed.type === 'not-found' && missed.specifier, 'bar/missing')
  assert.notEqual(plain.fingerprint, resolver.fingerprint)
})

test('fallbackPackages: a mapper rule that takes the specifier wins, and a lookup from a directory falls back too', () => {
  const root = writeTree({
    'packages/foo/package.json': JSON.stringify({ name: 'foo' }),
    'packages/foo/extra.js': '',
    'mapped.js': '',
    'src/a.js': '',
  })
  const mapper: ModuleMapper = {
    id: 'm',
    map: (specifier) =>
      specifier === 'foo/mapped'
        ? { rule: 'm', candidates: [join(root, 'mapped.js')], onMiss: 'error' }
        : null,
  }
  const resolver = createResolver({
    root,
    mappers: [mapper],
    extensions: EXTENSIONS,
    fallbackPackages: { foo: join(root, 'packages/foo') },
  })
  const mapped = resolver.resolve('foo/mapped', context(join(root, 'src/a.js')))
  assert.equal(mapped.type === 'file' && mapped.path, join(root, 'mapped.js'))
  const fromDir = resolver.resolve('foo/extra', {
    ...context(join(root, 'src/a.js'), 'require'),
    fromDirectory: join(root, 'src'),
  })
  assert.equal(fromDir.type === 'file' && fromDir.path, join(root, 'packages/foo/extra.js'))
})
