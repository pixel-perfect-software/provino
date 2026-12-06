/**
 * @jest-environment ./env/other-env.js
 */
// The docblock picks another project-local environment, which requires the typed helper too.
const seen = globalThis as { ANSWER?: unknown; OTHER?: unknown }

test('a docblock environment from the project loaded its typed helper', () => {
  expect(seen.OTHER).toBe(100)
  expect(seen.ANSWER).toBeUndefined()
})
