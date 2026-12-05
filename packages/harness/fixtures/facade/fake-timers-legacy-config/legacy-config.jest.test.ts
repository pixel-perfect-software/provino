// One check per test: a status in the golden is Jest's verdict on it.
test('the timers are real until a test fakes them', () => {
  expect(jest.isMockFunction(setTimeout)).toBe(false)
})
test('useFakeTimers() installs the legacy implementation', () => {
  jest.useFakeTimers()
  try {
    expect(jest.isMockFunction(setTimeout)).toBe(true)
    const log: string[] = []
    setImmediate(() => log.push('immediate'))
    jest.runAllImmediates()
    expect(log).toEqual(['immediate'])
  } finally {
    jest.useRealTimers()
  }
})
test('useFakeTimers({ legacyFakeTimers: false }) installs the modern one', () => {
  jest.useFakeTimers({ legacyFakeTimers: false })
  try {
    expect('clock' in setTimeout).toBe(true)
    expect(() => jest.runAllImmediates()).toThrow(
      '`jest.runAllImmediates()` is only available when using legacy fake timers.',
    )
  } finally {
    jest.useRealTimers()
  }
})
test('useRealTimers leaves real timers', () => {
  expect(jest.isMockFunction(setTimeout)).toBe(false)
  expect('clock' in setTimeout).toBe(false)
})
