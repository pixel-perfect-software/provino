// A virtual mock, then a dontMock or unmock of the same name.
const MISSING = /Cannot find module/

test('dontMock of a virtual bare name is accepted and the name then resolves to nothing', () => {
  jest.mock('virtual-only-name', () => ({ who: 'virtual' }), { virtual: true })
  expect((require('virtual-only-name') as { who: string }).who).toBe('virtual')
  expect(() => jest.dontMock('virtual-only-name')).not.toThrow()
  jest.resetModules()
  expect(() => require('virtual-only-name')).toThrow(MISSING)
})

test('unmock of a virtual bare name is accepted too', () => {
  jest.mock('virtual-other-name', () => ({ who: 'virtual' }), { virtual: true })
  expect(() => jest.unmock('virtual-other-name')).not.toThrow()
  expect(() => require('virtual-other-name')).toThrow(MISSING)
})

test('dontMock of a virtual relative name is read against this file', () => {
  jest.mock('./not-on-disk', () => ({ who: 'virtual' }), { virtual: true })
  expect(() => jest.dontMock('./not-on-disk')).not.toThrow()
  expect(() => require('./not-on-disk')).toThrow(MISSING)
})

test('dontMock of a name nothing registered still fails', () => {
  expect(() => jest.dontMock('never-registered-name')).toThrow(MISSING)
})
