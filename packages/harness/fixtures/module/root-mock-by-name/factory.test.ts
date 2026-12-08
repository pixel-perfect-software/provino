// `jest.mock` of a name with a root mock: the factory reaches the test file's `require` and the
// nested copy's importer alike. `pkg/extra` has no root mock, so a mock of it is keyed by the file.
type Who = { readonly who: string }
type Host = { readonly pkg: Who; readonly extra: Who }

jest.mock('pkg', () => ({ who: 'factory' }))
jest.mock('pkg/extra', () => ({ who: 'extra-factory' }))

test('the test file gets the factory', () => {
  expect((require('pkg') as Who).who).toBe('factory')
})

test('a package whose require resolves to its own nested copy gets the factory too', () => {
  expect((require('host') as Host).pkg.who).toBe('factory')
})

test('requireMock from an importer with a nested copy gets the factory too', () => {
  expect((require('host') as Host & { mocked(): Who }).mocked().who).toBe('factory')
})

test('a name with no root mock is keyed by file: the nested copy stays real', () => {
  expect((require('pkg/extra') as Who).who).toBe('extra-factory')
  expect((require('host') as Host).extra.who).toBe('nested-extra')
})
