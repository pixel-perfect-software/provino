// A package in node_modules after jest.resetModules() and inside jest.isolateModules: Jest's
// registry holds node_modules packages too, so each is evaluated again with fresh state.
type Singleton = {
  readonly dep: { hits: number }
  count(): number
  bump(): number
}
type Program = { readonly flags: readonly string[] }

const load = (): Singleton => require('singleton') as Singleton

test('two requires before a reset get one instance', () => {
  expect(load()).toBe(load())
})

test('after jest.resetModules a package is evaluated again, with fresh state', () => {
  const before = load()
  before.bump()
  jest.resetModules()
  const after = load()
  expect(after).not.toBe(before)
  expect(after.count()).toBe(0)
  expect(load()).toBe(after)
})

test('a dependency the package requires is evaluated again too', () => {
  const before = load()
  before.bump()
  jest.resetModules()
  const after = load()
  expect(after.dep).not.toBe(before.dep)
  expect(after.dep.hits).toBe(0)
})

test('a builtin stays the same object across a reset', () => {
  const before = require('node:path') as object
  jest.resetModules()
  expect(require('node:path')).toBe(before)
})

test('jest.isolateModules gives a package a fresh instance and leaves the outer one', () => {
  const outer = load()
  outer.bump()
  let inner: Singleton | undefined
  jest.isolateModules(() => {
    inner = load()
  })
  expect(inner).not.toBe(outer)
  expect(inner?.count()).toBe(0)
  expect(load()).toBe(outer)
})

test('jest.isolateModulesAsync gives a package a fresh instance too', async () => {
  const outer = load()
  let inner: Singleton | undefined
  await jest.isolateModulesAsync(async () => {
    await Promise.resolve()
    inner = load()
  })
  expect(inner).not.toBe(outer)
  expect(inner?.count()).toBe(0)
})

test('a module that registers a flag on a shared registry as it loads loads again after a reset', () => {
  const first = require('./cli.ts') as Program
  expect(first.flags).toEqual(['--color'])
  jest.resetModules()
  const second = require('./cli.ts') as Program
  expect(second).not.toBe(first)
  expect(second.flags).toEqual(['--color'])
})
