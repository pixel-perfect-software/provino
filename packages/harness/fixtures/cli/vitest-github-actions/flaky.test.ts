let calls = 0

it('flaky', { retry: 2 }, () => {
  calls++
  expect(calls).toBe(2)
})
