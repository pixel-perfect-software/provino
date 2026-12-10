// Extended before the test file loads, as a matcher library's setup file does.
expect.extend({
  toBeOdd(received: number) {
    return { pass: received % 2 === 1, message: () => `expected ${received} to be odd` }
  },
})
