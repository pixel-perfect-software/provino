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

test('doMock of a virtual name after a virtual mock replaces the factory', () => {
  jest.mock('virtual-domock-name', () => ({ who: 'first' }), { virtual: true })
  expect(() => jest.doMock('virtual-domock-name', () => ({ who: 'second' }))).not.toThrow()
  jest.resetModules()
  expect((require('virtual-domock-name') as { who: string }).who).toBe('second')
})

test('doMock after dontMock of a virtual name is accepted too', () => {
  jest.mock('virtual-redo-name', () => ({ who: 'first' }), { virtual: true })
  jest.dontMock('virtual-redo-name')
  expect(() => jest.doMock('virtual-redo-name', () => ({ who: 'again' }))).not.toThrow()
  jest.resetModules()
  expect((require('virtual-redo-name') as { who: string }).who).toBe('again')
})

test('dontMock of a name nothing registered still fails', () => {
  expect(() => jest.dontMock('never-registered-name')).toThrow(MISSING)
})
