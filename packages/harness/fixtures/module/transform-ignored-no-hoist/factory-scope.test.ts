// No transform takes this file, so the call below stays below the `const`, and its factory may
// read `spy`, a name that does not start with `mock`.
const spy = jest.fn(() => 'mocked')
jest.mock('./dep.ts', () => ({ f: spy }))

test('a factory reading a variable declared above it, in a file no transform takes', () => {
  const { f } = require('./dep.ts')
  expect(f()).toBe('mocked')
  expect(spy).toHaveBeenCalledTimes(1)
})
