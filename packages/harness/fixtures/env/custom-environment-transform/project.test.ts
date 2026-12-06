// Runs in the project's environment, which set the global from its typed helper.
const seen = globalThis as { ANSWER?: unknown; OTHER?: unknown }

test('the project environment loaded its typed helper', () => {
  expect(seen.ANSWER).toBe(42)
  expect(seen.OTHER).toBeUndefined()
})
