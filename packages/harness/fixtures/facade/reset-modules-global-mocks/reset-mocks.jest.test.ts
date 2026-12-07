// One check per test: a status in the golden is Jest's verdict on it. The tests run in order and
// share the file's global.
const g = globalThis as unknown as Record<string, unknown>
test('a jest.fn on a global key loses its calls and keeps its implementation', () => {
  const probe = jest.fn(() => 7)
  g.probe = probe
  probe()
  probe()
  expect(probe).toHaveBeenCalledTimes(2)
  jest.resetModules()
  expect(probe).toHaveBeenCalledTimes(0)
  expect(probe.mock.results).toEqual([])
  expect(probe()).toBe(7)
})
test('a spy on a global key loses its calls', () => {
  g.helper = () => 1
  const spy = jest.spyOn(g as { helper(): number }, 'helper')
  spy()
  jest.resetModules()
  expect(spy).toHaveBeenCalledTimes(0)
  expect(spy()).toBe(1)
})
test('a queued once-implementation survives the clear', () => {
  const probe = jest.fn(() => 'base')
  g.onceProbe = probe
  probe.mockReturnValueOnce('once')
  jest.resetModules()
  expect(probe()).toBe('once')
})
test('a mock that is not on the global is left alone', () => {
  const local = jest.fn()
  local()
  jest.resetModules()
  expect(local).toHaveBeenCalledTimes(1)
})
test('a mock nested in an object on the global is left alone', () => {
  const nested = jest.fn()
  g.holder = { nested }
  nested()
  jest.resetModules()
  expect(nested).toHaveBeenCalledTimes(1)
})
test('a mock on a non-enumerable global key is left alone', () => {
  const hidden = jest.fn()
  Object.defineProperty(g, 'hidden', { value: hidden, enumerable: false, configurable: true })
  hidden()
  jest.resetModules()
  expect(hidden).toHaveBeenCalledTimes(1)
})
test('a value that only carries the marker is left alone, and nothing throws', () => {
  g.forged = { _isMockFunction: true }
  g.forgedFn = Object.assign(() => 1, { _isMockFunction: true })
  g.empty = null
  expect(() => jest.resetModules()).not.toThrow()
  expect(g.forged).toEqual({ _isMockFunction: true })
})
test('isolateModules clears no global mock', () => {
  const probe = jest.fn()
  g.isolated = probe
  probe()
  jest.isolateModules(() => {})
  expect(probe).toHaveBeenCalledTimes(1)
})
test('a mock on the global is cleared again on every reset', () => {
  const probe = jest.fn()
  g.repeat = probe
  probe()
  jest.resetModules()
  probe()
  expect(probe).toHaveBeenCalledTimes(1)
  jest.resetModules()
  expect(probe).toHaveBeenCalledTimes(0)
})
