// Skipped describes, each holding tests: the light runner reports each describe as one result.
describe('outer', () => {
  describe.skip('a skipped describe', () => {
    test('first', () => {})
    test('second', () => {})
    describe('nested', () => {
      test('third', () => {})
    })
  })

  test('runs', () => {})
})

xdescribe('a top-level skipped describe', () => {
  test('fourth', () => {})
})

test.skip('a skipped test', () => {})

// An empty skipped describe is still one pending result.
describe.skip('an empty skipped describe', () => {})
