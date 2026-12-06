test('line one\nline two', () => {
  expect('new').toMatchSnapshot()
})

test('windows\r\nline', () => {
  expect('new').toMatchSnapshot('a hint\nmore')
})
