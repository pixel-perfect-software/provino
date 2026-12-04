// One check per test: a status in the golden is Jest's verdict on it. The tests run in order and
// share the file's legacy clock.
test('the timer globals are mock functions without a call', () => {
  expect(jest.isMockFunction(setTimeout)).toBe(true)
  expect(jest.isMockFunction(setImmediate)).toBe(true)
  expect(jest.isMockFunction(process.nextTick)).toBe(true)
  expect('clock' in setTimeout).toBe(false)
})
test('a call is recorded on the mock', () => {
  setTimeout(() => {}, 10)
  expect(setTimeout).toHaveBeenCalledTimes(1)
  expect(setTimeout).toHaveBeenLastCalledWith(expect.any(Function), 10)
  jest.clearAllTimers()
})
test('Date stays real', () => {
  expect(Date.now()).toBeGreaterThan(1_000_000_000_000)
})
test('a timeout fires when the clock is advanced', () => {
  const fired: number[] = []
  setTimeout(() => fired.push(1), 100)
  expect(fired).toEqual([])
  jest.advanceTimersByTime(100)
  expect(fired).toEqual([1])
})
test('runAllImmediates and runAllTicks run their queues', () => {
  const log: string[] = []
  setImmediate(() => log.push('immediate'))
  process.nextTick(() => log.push('tick'))
  jest.runAllTicks()
  jest.runAllImmediates()
  expect(log).toEqual(['tick', 'immediate'])
})
test('setSystemTime is not available', () => {
  expect(() => jest.setSystemTime(0)).toThrow(
    '`jest.setSystemTime()` is not available when using legacy fake timers.',
  )
})
test('useRealTimers puts the real ones back', () => {
  jest.useRealTimers()
  expect(jest.isMockFunction(setTimeout)).toBe(false)
  expect(jest.isMockFunction(process.nextTick)).toBe(false)
})
