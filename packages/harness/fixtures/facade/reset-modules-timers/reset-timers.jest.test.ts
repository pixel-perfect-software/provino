// One check per test: a status in the golden is Jest's verdict on it. The tests run in order and
// share the file's clocks; each one puts the real timers back when it is done.
afterEach(() => {
  jest.clearAllTimers()
  jest.useRealTimers()
})
test('with no fake timers installed, resetModules returns jest and throws nothing', () => {
  expect(jest.resetModules()).toBe(jest)
})
test('modern fake timers keep their pending timers', () => {
  const fired: number[] = []
  jest.useFakeTimers()
  setTimeout(() => fired.push(1), 100)
  expect(jest.getTimerCount()).toBe(1)
  jest.resetModules()
  expect(jest.getTimerCount()).toBe(1)
  jest.advanceTimersByTime(100)
  expect(fired).toEqual([1])
})
test('legacy fake timers lose their pending timers, intervals and immediates', () => {
  const fired: string[] = []
  jest.useFakeTimers({ legacyFakeTimers: true })
  setTimeout(() => fired.push('timeout'), 100)
  setInterval(() => fired.push('interval'), 50)
  setImmediate(() => fired.push('immediate'))
  expect(jest.getTimerCount()).toBe(3)
  expect(jest.resetModules()).toBe(jest)
  expect(jest.getTimerCount()).toBe(0)
  jest.advanceTimersByTime(1000)
  jest.runAllImmediates()
  expect(fired).toEqual([])
})
test('legacy fake timers still work after the reset', () => {
  const fired: number[] = []
  jest.useFakeTimers({ legacyFakeTimers: true })
  jest.resetModules()
  setTimeout(() => fired.push(1), 100)
  expect(jest.getTimerCount()).toBe(1)
  jest.advanceTimersByTime(100)
  expect(fired).toEqual([1])
})
test('the legacy timer globals are mocks on the global, so a reset clears their calls', () => {
  jest.useFakeTimers({ legacyFakeTimers: true })
  setTimeout(() => {}, 10)
  setTimeout(() => {}, 20)
  expect(setTimeout).toHaveBeenCalledTimes(2)
  jest.resetModules()
  expect(jest.isMockFunction(setTimeout)).toBe(true)
  expect(setTimeout).toHaveBeenCalledTimes(0)
})
test('legacy fake timers with nothing pending reset without a throw', () => {
  jest.useFakeTimers({ legacyFakeTimers: true })
  expect(() => jest.resetModules()).not.toThrow()
  expect(jest.getTimerCount()).toBe(0)
})
test('legacy fake timers made earlier are cleared after a switch to modern timers', () => {
  jest.useFakeTimers({ legacyFakeTimers: true })
  setTimeout(() => {}, 100)
  jest.useFakeTimers()
  jest.resetModules()
  jest.useFakeTimers({ legacyFakeTimers: true })
  expect(jest.getTimerCount()).toBe(0)
})
test('isolateModules clears no timers', () => {
  jest.useFakeTimers({ legacyFakeTimers: true })
  setTimeout(() => {}, 100)
  jest.isolateModules(() => {})
  expect(jest.getTimerCount()).toBe(1)
})
test('isolateModulesAsync clears no timers', async () => {
  jest.useFakeTimers({ legacyFakeTimers: true })
  setTimeout(() => {}, 100)
  await jest.isolateModulesAsync(async () => {})
  expect(jest.getTimerCount()).toBe(1)
})
