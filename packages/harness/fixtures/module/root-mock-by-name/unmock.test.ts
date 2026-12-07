// Without a mock call the root mock serves every importer; `jest.unmock` of the name gives every
// importer its own real copy, the nested one included.
type Who = { readonly who: string }
type Host = { readonly pkg: Who; readonly extra: Who }

test('the root mock serves the test file and the importer with a nested copy', () => {
  expect((require('pkg') as Who).who).toBe('root-mock')
  expect((require('host') as Host).pkg.who).toBe('root-mock')
})

test('after unmock each importer gets its own real copy', () => {
  jest.unmock('pkg')
  jest.resetModules()
  expect((require('pkg') as Who).who).toBe('top')
  expect((require('host') as Host).pkg.who).toBe('nested')
})
