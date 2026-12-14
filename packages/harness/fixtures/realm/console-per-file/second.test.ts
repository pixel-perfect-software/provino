/** @provino-isolate realm */

// Each file gets a console of its own: what an earlier file wrote onto its console (a method
// replaced with a mock, a property added) is not on this one.
test('gets a console no earlier file wrote onto (second)', () => {
  expect(jest.isMockFunction(console.warn)).toBe(false)
  expect('marker' in console).toBe(false)
  expect(typeof { ...console }.warn).toBe('function')
  const spy = jest.spyOn(console, 'warn').mockImplementation(() => {})
  console.warn('once')
  expect(spy).toHaveBeenCalledTimes(1)
  spy.mockRestore()
})

// As a helper that replaces console methods and never puts them back does.
test('writes a mock and a property straight onto its console, never restored (second)', () => {
  console.warn = jest.fn()
  Reflect.set(console, 'marker', 'second')
  expect(jest.isMockFunction(console.warn)).toBe(true)
})
