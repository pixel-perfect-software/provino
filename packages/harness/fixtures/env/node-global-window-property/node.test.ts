/**
 * @jest-environment node
 */
// Each title is what the test saw, so the golden records it; an error is recorded by its class.
const probe = (read) => {
  try {
    return String(read())
  } catch (error) {
    return `throws ${error?.constructor?.name}`
  }
}

test(`the deletion mode on the global: ${probe(() => globalThis[Symbol.for('$$jest-deletion-mode')])}`, () => {})
