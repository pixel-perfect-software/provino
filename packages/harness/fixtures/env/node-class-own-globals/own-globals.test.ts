// Each title is what the test saw, so the golden records it; an error is recorded by its class.
const probe = (read) => {
  try {
    return String(read())
  } catch (error) {
    return `throws ${error?.constructor?.name}`
  }
}

test(`navigator.userAgent: ${probe(() => navigator.userAgent)}`, () => {})
test(`Event.name: ${probe(() => Event.name)}`, () => {})
test(`typeof HTMLElement: ${probe(() => typeof HTMLElement)}`, () => {})
test(`typeof document: ${probe(() => typeof document)}`, () => {})
test(`typeof setImmediate: ${probe(() => typeof setImmediate)}`, () => {})
