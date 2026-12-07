// `jest.doMock` of the name, before anything requires it, reaches the nested copy's importer too.
type Who = { readonly who: string }
type Host = { readonly pkg: Who; readonly extra: Who }

jest.doMock('pkg', () => ({ who: 'do-mock' }))

test('the test file gets the factory', () => {
  expect((require('pkg') as Who).who).toBe('do-mock')
})

test('a package whose require resolves to its own nested copy gets the factory too', () => {
  expect((require('host') as Host).pkg.who).toBe('do-mock')
})
