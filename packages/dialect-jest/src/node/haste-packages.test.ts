// Jest's haste packages as the reader collects them: the named package.json files under `roots`
// outside node_modules, what the haste map leaves out (an ignored path, a symlink, a name two files
// share, a config whose extensions have no `json`), and the collision warning's text. The run
// through `provino jest` is held to Jest 30.5.2 by `provino`'s `jest-haste-packages.test.ts`.
import { type Dirent, mkdirSync, readdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, expect, test } from 'provino'
import { hastePackages } from './haste-packages.ts'
import { createJestConfigReader, jestHastePackages } from './index.ts'
import { oracleRequireResolve, removeTree, type Tree, writeTree } from './internal/test-support.ts'

const trees: string[] = []
afterAll(() => {
  for (const tree of trees) removeTree(tree)
})

function tree(files: Tree): string {
  const root = writeTree(files)
  trees.push(root)
  return root
}

async function readNeutral(root: string) {
  const reader = createJestConfigReader({
    cwd: root,
    requireResolve: oracleRequireResolve,
    seed: 0,
  })
  const source = await reader.find(root)
  if (source === undefined) throw new Error('no config')
  const raw = await reader.load(source)
  const resolved = await reader.resolve(raw, source)
  const [neutral] = reader.toNeutral(resolved.value).value
  const [config] = resolved.value.configs
  if (neutral === undefined || config === undefined) throw new Error('no project')
  return { ...jestHastePackages(neutral, config), config }
}

const pkg = (name: string) => `${JSON.stringify({ name, version: '1.0.0' })}\n`

test('every named package.json under roots, outside node_modules, by name to its directory', async () => {
  const root = tree({
    'jest.config.js': "module.exports = { modulePathIgnorePatterns: ['<rootDir>/ignored/'] }\n",
    'packages/foo/package.json': pkg('foo'),
    'packages/scoped/package.json': pkg('@scope/baz'),
    'packages/nameless/package.json': '{ "version": "1.0.0" }\n',
    'packages/broken/package.json': '{ not json\n',
    'node_modules/installed/package.json': pkg('installed'),
    'packages/foo/node_modules/nested/package.json': pkg('nested'),
    'ignored/qux/package.json': pkg('qux'),
  })
  const { project, diagnostics } = await readNeutral(root)
  expect(project.resolution?.fallbackPackages).toEqual({
    foo: join(root, 'packages/foo'),
    '@scope/baz': join(root, 'packages/scoped'),
  })
  expect(diagnostics.filter((d) => d.code === 'JEST_HASTE_COLLISION')).toEqual([])
})

test("a name two package.json files share is no package, with jest-haste-map's warning", async () => {
  const root = tree({
    'jest.config.js': 'module.exports = {}\n',
    'one/dup/package.json': pkg('dup'),
    'two/dup/package.json': pkg('dup'),
    'three/dup/package.json': pkg('dup'),
    'one/single/package.json': pkg('single'),
  })
  const { project, diagnostics } = await readNeutral(root)
  expect(project.resolution?.fallbackPackages).toEqual({ single: join(root, 'one/single') })
  // One warning for the first pair; a third file of the name joins the collision silently.
  expect(diagnostics.filter((d) => d.code === 'JEST_HASTE_COLLISION')).toEqual([
    {
      level: 'warning',
      code: 'JEST_HASTE_COLLISION',
      message: [
        'jest-haste-map: Haste module naming collision: dup',
        '  The following files share their name; please adjust your hasteImpl:',
        '    * <rootDir>/one/dup/package.json',
        '    * <rootDir>/three/dup/package.json',
        '',
      ].join('\n'),
    },
  ])
})

test('only the roots are crawled, and nothing without json among the module file extensions', async () => {
  const root = tree({
    'jest.config.js': "module.exports = { roots: ['<rootDir>/src'] }\n",
    'src/a/package.json': pkg('a'),
    'other/b/package.json': pkg('b'),
  })
  expect((await readNeutral(root)).project.resolution?.fallbackPackages).toEqual({
    a: join(root, 'src/a'),
  })
  const noJson = tree({
    'jest.config.js': "module.exports = { moduleFileExtensions: ['js'] }\n",
    'src/a/package.json': pkg('a'),
  })
  expect((await readNeutral(noJson)).project.resolution?.fallbackPackages).toBeUndefined()
})

test('a symlinked directory is never followed, even under haste.enableSymlinks', async () => {
  const outside = tree({ 'linked/package.json': pkg('linked') })
  const files: Tree = { 'src/own/package.json': pkg('own') }
  const plain = tree({ ...files, 'jest.config.js': 'module.exports = {}\n' })
  symlinkSync(join(outside, 'linked'), join(plain, 'src/link'))
  expect((await readNeutral(plain)).project.resolution?.fallbackPackages).toEqual({
    own: join(plain, 'src/own'),
  })
  const following = tree({
    ...files,
    'jest.config.js': 'module.exports = { haste: { enableSymlinks: true }, watchman: false }\n',
  })
  symlinkSync(join(outside, 'linked'), join(following, 'src/link'))
  // jest-haste-map 30.5.1 lists a symlinked directory as one entry and never walks it.
  expect((await readNeutral(following)).project.resolution?.fallbackPackages).toEqual({
    own: join(following, 'src/own'),
  })
})

test('a symlinked package.json counts only under haste.enableSymlinks', async () => {
  const outside = tree({ 'real/package.json': pkg('linked-file') })
  const files: Tree = { 'src/own/package.json': pkg('own') }
  const plain = tree({ ...files, 'jest.config.js': 'module.exports = {}\n' })
  mkdirSync(join(plain, 'src/file'))
  symlinkSync(join(outside, 'real/package.json'), join(plain, 'src/file/package.json'))
  expect((await readNeutral(plain)).project.resolution?.fallbackPackages).toEqual({
    own: join(plain, 'src/own'),
  })
  const following = tree({
    ...files,
    'jest.config.js': 'module.exports = { haste: { enableSymlinks: true }, watchman: false }\n',
  })
  mkdirSync(join(following, 'src/file'))
  symlinkSync(join(outside, 'real/package.json'), join(following, 'src/file/package.json'))
  expect((await readNeutral(following)).project.resolution?.fallbackPackages).toEqual({
    own: join(following, 'src/own'),
    'linked-file': join(following, 'src/file'),
  })
})

test('an ignored directory, a VCS directory and node_modules are pruned, not walked', async () => {
  const root = tree({
    'jest.config.js': "module.exports = { modulePathIgnorePatterns: ['<rootDir>/ignored/'] }\n",
    'packages/foo/package.json': pkg('foo'),
    'ignored/deep/er/package.json': pkg('ignored'),
    '.git/objects/ab/package.json': pkg('in-git'),
    '.hg/store/package.json': pkg('in-hg'),
    '.sl/store/package.json': pkg('in-sl'),
    'node_modules/installed/package.json': pkg('installed'),
  })
  const { config } = await readNeutral(root)
  const entered: string[] = []
  const readdir = (directory: string): readonly Dirent[] => {
    entered.push(directory)
    return readdirSync(directory, { withFileTypes: true })
  }
  expect(hastePackages(config, readdir).packages).toEqual({ foo: join(root, 'packages/foo') })
  expect(entered.toSorted()).toEqual(
    [root, join(root, 'packages'), join(root, 'packages/foo')].toSorted(),
  )
})

test('every file under any __mocks__ directory is a manual mock, by its path under __mocks__', async () => {
  const root = tree({
    'jest.config.js': "module.exports = { modulePathIgnorePatterns: ['<rootDir>/ignored/'] }\n",
    '__mocks__/top.js': '',
    'src/__mocks__/not-installed/entry.js': '',
    'src/__mocks__/@scope/pkg.ts': '',
    'lib/deep/__mocks__/dir-pkg/index.js': '',
    'lib/deep/__mocks__/own/index.js': '',
    'lib/deep/__mocks__/own.js': '',
    'src/__mocks__/notes.md': '',
    'src/helper.js': '',
    'ignored/__mocks__/hidden.js': '',
    'node_modules/pkg/__mocks__/installed.js': '',
    '.git/__mocks__/in-git.js': '',
  })
  const { project, diagnostics } = await readNeutral(root)
  expect(project.resolution?.manualMocks).toEqual({
    top: join(root, '__mocks__/top.js'),
    'not-installed/entry': join(root, 'src/__mocks__/not-installed/entry.js'),
    '@scope/pkg': join(root, 'src/__mocks__/@scope/pkg.ts'),
    'dir-pkg/index': join(root, 'lib/deep/__mocks__/dir-pkg/index.js'),
    // `name/index` answers `name` too, as jest-haste-map's `getMockModule` does, unless `name` has a file.
    'dir-pkg': join(root, 'lib/deep/__mocks__/dir-pkg/index.js'),
    'own/index': join(root, 'lib/deep/__mocks__/own/index.js'),
    own: join(root, 'lib/deep/__mocks__/own.js'),
  })
  expect(diagnostics).toEqual([])
})

test("a mock name two files share keeps the later file, with jest-haste-map's warning", async () => {
  const root = tree({
    'jest.config.js': 'module.exports = {}\n',
    'one/__mocks__/dup.js': '',
    'two/__mocks__/dup.js': '',
  })
  const { project, diagnostics } = await readNeutral(root)
  expect(project.resolution?.manualMocks).toEqual({ dup: join(root, 'two/__mocks__/dup.js') })
  expect(diagnostics).toEqual([
    {
      level: 'warning',
      code: 'JEST_HASTE_DUPLICATE_MOCK',
      message: [
        'jest-haste-map: duplicate manual mock found: dup',
        '  The following files share their name; please delete one of them:',
        '    * <rootDir>/one/__mocks__/dup.js',
        '    * <rootDir>/two/__mocks__/dup.js',
        '',
      ].join('\n'),
    },
  ])
})

test('mocks are crawled without json among the extensions, and only under the roots', async () => {
  const root = tree({
    'jest.config.js':
      "module.exports = { roots: ['<rootDir>/src'], moduleFileExtensions: ['js'] }\n",
    '__mocks__/outside.js': '',
    'src/__mocks__/inside.js': '',
    'src/__mocks__/typed.ts': '',
    'src/a/package.json': pkg('a'),
  })
  const { project } = await readNeutral(root)
  expect(project.resolution?.manualMocks).toEqual({ inside: join(root, 'src/__mocks__/inside.js') })
  expect(project.resolution?.fallbackPackages).toBeUndefined()
})

test('a pattern that a longer path can stop matching prunes nothing, and filters as before', async () => {
  // `ignored$` matches the directory `.../ignored` and none of its files, so they all count.
  const root = tree({
    'jest.config.js': "module.exports = { modulePathIgnorePatterns: ['ignored$'] }\n",
    'ignored/kept/package.json': pkg('kept'),
  })
  expect((await readNeutral(root)).project.resolution?.fallbackPackages).toEqual({
    kept: join(root, 'ignored/kept'),
  })
})
