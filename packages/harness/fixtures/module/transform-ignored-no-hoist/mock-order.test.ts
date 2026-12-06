// Nothing moves `jest.mock` above the `require` written before it.
const before = require('./dep.ts')
jest.mock('./dep.ts', () => ({ f: () => 'mocked' }))
const after = require('./dep.ts')

test('a require above an unhoisted jest.mock gets the real module', () => {
  expect(before.f()).toBe('real')
})

test('a require below it gets the mock', () => {
  expect(after.f()).toBe('mocked')
})
