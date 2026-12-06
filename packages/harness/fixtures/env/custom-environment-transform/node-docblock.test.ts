/**
 * @jest-environment node
 */
// The docblock picks `node`: the project's environment never sets this file up.
const seen = globalThis as { ANSWER?: unknown; OTHER?: unknown }

test('a node docblock runs without the project environment', () => {
  expect(seen.ANSWER).toBeUndefined()
  expect(seen.OTHER).toBeUndefined()
})
