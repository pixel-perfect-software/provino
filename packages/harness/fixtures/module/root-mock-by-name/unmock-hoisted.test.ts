// A hoisted `jest.unmock` of the name before any require: the root mock is off for every importer.
type Who = { readonly who: string }
type Host = { readonly pkg: Who; readonly extra: Who }

jest.unmock('pkg')

test('the test file gets its real copy', () => {
  expect((require('pkg') as Who).who).toBe('top')
})

test('a package whose require resolves to its own nested copy gets that real copy', () => {
  expect((require('host') as Host).pkg.who).toBe('nested')
})
