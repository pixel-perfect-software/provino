// A workspace package's subpath its `exports` leaves out, reached through the haste map's
// package fallback after normal resolution misses.
type Which = { readonly which: string }

test('the installed copy wins for the bare name', () => {
  expect((require('foo') as Which).which).toBe('installed')
})

test('a subpath the exports leave out comes from the workspace directory', () => {
  expect((require('foo/extra') as Which).which).toBe('workspace extra')
})

test('an extensionless nested subpath comes from the workspace directory', () => {
  expect((require('foo/lib/deep') as Which).which).toBe('workspace deep')
})

test('a setup file reaches the subpath too', () => {
  expect((globalThis as { fromSetup?: string }).fromSetup).toBe('workspace extra')
})

test('require.resolve answers the workspace file', () => {
  expect(require.resolve('foo/extra').endsWith('/packages/foo/extra.js')).toBe(true)
})

test('a package installed nowhere resolves its bare name to its main', () => {
  expect((require('bar') as Which).which).toBe('bar main')
})

test('a missing file of a registered package stays missing', () => {
  expect(() => require('bar/missing')).toThrow("Cannot find module 'bar/missing'")
})

test('a scoped package gets no fallback', () => {
  expect(() => require('@scope/baz/extra')).toThrow("Cannot find module '@scope/baz/extra'")
})

test('a package under modulePathIgnorePatterns is not registered', () => {
  expect(() => require('qux/extra')).toThrow("Cannot find module 'qux/extra'")
})
