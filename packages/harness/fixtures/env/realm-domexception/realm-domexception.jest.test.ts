test('a DOMException made in the test is an instance of Error', () => {
  expect(new DOMException('x') instanceof Error).toBe(true)
})
test('a DOMException the DOM throws is an instance of Error', () => {
  let thrown: unknown
  try {
    document.querySelector('[')
  } catch (error) {
    thrown = error
  }
  expect(thrown instanceof DOMException).toBe(true)
  expect(thrown instanceof Error).toBe(true)
})
test('a DOMException is an instance of Object', () => {
  expect(new DOMException('x') instanceof Object).toBe(true)
})
