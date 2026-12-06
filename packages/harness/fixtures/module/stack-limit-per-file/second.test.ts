// Loads nothing: the limit is the runner's own, whatever an earlier file's package set.
test('a file that loads no such package starts at the runner’s limit', () => {
  expect(Error.stackTraceLimit).toBe(100)
})
