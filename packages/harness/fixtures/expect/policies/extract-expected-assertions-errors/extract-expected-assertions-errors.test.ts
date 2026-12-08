// jest-circus's adapter calls `extractExpectedAssertionsErrors` on the `@jest/expect` module at the end
// of a test: it returns one entry per unmet `expect.assertions(n)` or `expect.hasAssertions()` and
// resets the four counters. The same function is on the global `expect`.
const extract = (): Array<{ actual: string | number; error: Error; expected: string }> =>
  (
    expect as unknown as { extractExpectedAssertionsErrors: typeof extract }
  ).extractExpectedAssertionsErrors()

test('assertions(2) with one assertion made', () => {
  expect.assertions(2)
  expect(1).toBe(1)
  const errors = extract()
  expect(errors.length).toBe(1)
  expect(Object.keys(errors[0]!).sort()).toEqual(['actual', 'error', 'expected'])
  expect(errors[0]!.actual).toBe('1')
  expect(errors[0]!.expected).toBe('2')
  expect(errors[0]!.error).toBeInstanceOf(Error)
  expect(errors[0]!.error.message).toContain('to be called but received')
  expect(errors[0]!.error.message).toContain('.assertions(')
})

test('hasAssertions with none made', () => {
  expect.hasAssertions()
  const errors = extract()
  expect(errors.length).toBe(1)
  expect(errors[0]!.actual).toBe('none')
  expect(errors[0]!.expected).toBe('at least one')
  expect(errors[0]!.error.message).toContain('.hasAssertions(')
  expect(errors[0]!.error.message).toContain('received none')
})

test('both unmet, in order', () => {
  expect.assertions(3)
  expect.hasAssertions()
  const errors = extract()
  expect(errors.map((entry) => [entry.actual, entry.expected])).toEqual([
    ['0', '3'],
    ['none', 'at least one'],
  ])
})

test('a met count and a met hasAssertions give none', () => {
  expect.assertions(1)
  expect.hasAssertions()
  expect(1).toBe(1)
  expect(extract()).toEqual([])
})

test('assertions(0) with none made gives none', () => {
  expect.assertions(0)
  expect(extract()).toEqual([])
})

test('nothing set gives none', () => {
  expect(extract()).toEqual([])
})

test('it resets the counters, so a second call has nothing left', () => {
  expect.assertions(5)
  expect.hasAssertions()
  expect(extract().length).toBe(2)
  const state = expect.getState()
  expect(state.expectedAssertionsNumber).toBeNull()
  expect(state.isExpectingAssertions).toBe(false)
  expect(extract()).toEqual([])
})

test('it resets the assertion count it read', () => {
  expect.assertions(2)
  expect(1).toBe(1)
  expect(1).toBe(1)
  const errors = extract()
  const { assertionCalls, numPassingAsserts } = expect.getState()
  expect(errors).toEqual([])
  expect(assertionCalls).toBe(0)
  expect(numPassingAsserts).toBe(0)
})
