// One check per test: a status in the golden is Jest's verdict on it. Every test runs after a
// `resetMocks` reset, the first one included.
const fires = (): number[] => {
  const fired: number[] = []
  setTimeout(() => fired.push(1), 100)
  jest.advanceTimersByTime(100)
  return fired
}
test('the first test: a timeout fires when the clock is advanced', () => {
  expect(fires()).toEqual([1])
})
test('the second test: the timeouts still fire after the reset', () => {
  expect(fires()).toEqual([1])
})
test('the third test: the timer globals are mocks with no calls yet', () => {
  expect(jest.isMockFunction(setTimeout)).toBe(true)
  expect(setTimeout).toHaveBeenCalledTimes(0)
  const log: string[] = []
  setImmediate(() => log.push('immediate'))
  process.nextTick(() => log.push('tick'))
  jest.runAllTicks()
  jest.runAllImmediates()
  expect(log).toEqual(['tick', 'immediate'])
})
