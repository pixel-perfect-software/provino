test("the setup file's global is set for this file", () => {
  expect(__SETUP_FLAG__).toBe('set by the setup file')
})

test('a global the first file set is gone', () => {
  expect(typeof __SET_BY_LATE__).toBe('undefined')
})
