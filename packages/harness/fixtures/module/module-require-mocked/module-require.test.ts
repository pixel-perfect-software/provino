jest.mock('./mocked.cjs', () => ({ which: 'mocked' }))

const probe = require('./probe.cjs') as Record<string, unknown>

test('module.require is the module’s own require, and does not enumerate', () => {
  expect(probe.typeofRequire).toBe('function')
  expect(probe.sameAsRequire).toBe(true)
  expect(probe.ownProperty).toBe(true)
  expect(probe.enumerable).toBe(false)
})

test('it gives Node’s timers and the sibling require gives', () => {
  expect(probe.builtinThroughCall).toBe(true)
  expect(probe.siblingSameInstance).toBe(true)
})

test('a mocked module comes back mocked through it', () => {
  expect(probe.mockedModule).toBe('mocked')
})
