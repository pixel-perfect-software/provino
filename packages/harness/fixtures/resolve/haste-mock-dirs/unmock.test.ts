// `jest.unmock` of a name a deep mock has.
type Who = { readonly who: string }

jest.unmock('installed-pkg')
jest.unmock('helper')

test('an unmocked installed package is the real one', () => {
  expect((require('installed-pkg') as Who).who).toBe('real-installed')
})

test('an unmocked name that only a mock has is missing', () => {
  expect(() => require('helper')).toThrow("Cannot find module 'helper'")
})
