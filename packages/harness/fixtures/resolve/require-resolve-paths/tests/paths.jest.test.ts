const { writeFileSync } = require('node:fs') as typeof import('node:fs')
const { join, relative } = require('node:path') as typeof import('node:path')

const root = join(__dirname, '..')
const fromRoot = (path: string): string => relative(root, path).split('\\').join('/')

test('a bare name is found from a listed directory the requiring file cannot reach', () => {
  expect(() => require.resolve('hidden-pkg')).toThrow("Cannot find module 'hidden-pkg'")
  const resolved = require.resolve('hidden-pkg', { paths: [join(root, 'store/jest')] })
  expect(fromRoot(resolved)).toBe('store/node_modules/hidden-pkg/index.js')
})

test("a relative directory in paths is taken from the requiring file's directory", () => {
  const resolved = require.resolve('hidden-pkg', { paths: ['../store/jest'] })
  expect(fromRoot(resolved)).toBe('store/node_modules/hidden-pkg/index.js')
})

test('a relative name resolves against a listed directory', () => {
  const resolved = require.resolve('./tsconfig.json', { paths: [join(root, 'config')] })
  expect(fromRoot(resolved)).toBe('config/tsconfig.json')
})

test('a later directory is tried when an earlier one misses', () => {
  const resolved = require.resolve('./tsconfig.json', {
    paths: [join(root, 'src'), join(root, 'config')],
  })
  expect(fromRoot(resolved)).toBe('config/tsconfig.json')
})

test('a bare name is looked up in the listed directory itself', () => {
  const resolved = require.resolve('self-pkg', { paths: [join(root, 'vendor')] })
  expect(fromRoot(resolved)).toBe('vendor/self-pkg/index.ts')
})

test('a moduleNameMapper rule answers before the listed directories', () => {
  const resolved = require.resolve('mapped-name', { paths: [join(root, 'store/jest')] })
  expect(fromRoot(resolved)).toBe('src/mapped.ts')
})

test('a name no listed directory has throws, naming the paths', () => {
  let error: (Error & { code?: string }) | undefined
  try {
    require.resolve('nowhere-pkg', { paths: ['../store/jest', 'missing'] })
  } catch (thrown) {
    error = thrown as Error & { code?: string }
  }
  writeFileSync(join(root, 'miss-message.txt'), error?.message ?? '')
  expect(error?.code).toBe('MODULE_NOT_FOUND')
  expect(error?.message).toBe(
    `Cannot resolve module 'nowhere-pkg' from paths ['../store/jest', 'missing'] from ${__filename}`,
  )
})
