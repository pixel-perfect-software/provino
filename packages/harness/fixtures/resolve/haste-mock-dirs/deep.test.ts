// A file under any `__mocks__` directory below the roots is the mock of its path under `__mocks__`.
type Who = { readonly who: string }

test('a deep mock of a package that is not installed serves its subpath', () => {
  expect((require('not-installed-pkg/entry') as Who).who).toBe('deep-entry')
})

test('a deep mock named like an installed package', () => {
  expect((require('installed-pkg') as Who).who).toBe('deep-installed')
})

test('a mock beside a user module serves the bare name', () => {
  expect((require('helper') as Who).who).toBe('mock-helper')
})

test('a relative require of the user module stays real', () => {
  expect((require('./src/helper.ts') as Who).who).toBe('real-helper')
})

test("a deep mock directory's index serves the bare name", () => {
  expect((require('dir-pkg') as Who).who).toBe('deep-dir-index')
})
