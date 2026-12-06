// A test.only inside a skipped describe: the light runner never walks into the describe.
describe.skip('a skipped describe', () => {
  test.only('a focused test that would fail', () => {
    throw new Error('this test must not run')
  })
})

test('a test outside it', () => {})
