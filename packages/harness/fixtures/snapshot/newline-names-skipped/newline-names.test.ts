test('runs', () => {
  expect('ran').toMatchSnapshot()
})

test.skip('skipped\nline', () => {
  expect('break').toMatchSnapshot()
})

test.skip('skipped \\n backslash', () => {
  expect('backslash').toMatchSnapshot()
})
