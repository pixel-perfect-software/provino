// One check per test: a status in the golden is Jest's verdict on it.
beforeEach(() => {
  jest.useFakeTimers({ legacyFakeTimers: true })
})
afterEach(() => {
  jest.clearAllTimers()
  jest.useRealTimers()
})
test('runAllTimers runs nested timers in time order, after the ticks and immediates', () => {
  const fired: string[] = []
  setTimeout(() => {
    fired.push('a@100')
    setTimeout(() => fired.push('c@150'), 50)
  }, 100)
  setTimeout(() => fired.push('b@120'), 120)
  setImmediate(() => fired.push('immediate'))
  process.nextTick(() => fired.push('tick'))
  jest.runAllTimers()
  expect(fired).toEqual(['tick', 'immediate', 'a@100', 'b@120', 'c@150'])
  expect(jest.now()).toBe(150)
})
test('getTimerCount counts the timers, immediates and ticks', () => {
  setTimeout(() => {}, 10)
  setInterval(() => {}, 20)
  setImmediate(() => {})
  process.nextTick(() => {})
  expect(jest.getTimerCount()).toBe(4)
  jest.runAllTicks()
  expect(jest.getTimerCount()).toBe(3)
})
test('runAllTimers gives up after 100000 timers', () => {
  const loop = (): void => {
    setTimeout(loop, 0)
  }
  loop()
  expect(() => jest.runAllTimers()).toThrow(
    "Ran 100000 timers, and there are still more! Assuming we've hit an infinite recursion and bailing out...",
  )
})
test('an async member legacy timers lack rejects with a TypeError', async () => {
  let promise: Promise<unknown> | undefined
  expect(() => {
    promise = jest.runAllTimersAsync()
  }).not.toThrow()
  await expect(promise).rejects.toThrow(
    '`jest.runAllTimersAsync()` is not available when using legacy fake timers.',
  )
  await expect(promise).rejects.toHaveProperty('name', 'TypeError')
})
