test('a multi-line string', () => {
  expect('alpha\nBETA\ngamma\ndelta\nepsilon').toMatchSnapshot()
})

test('a string whose last line is empty', () => {
  expect('head\nbody\n').toMatchSnapshot()
})

test('an object', () => {
  expect({ id: 2, tags: ['a', 'b'] }).toMatchSnapshot()
})

test('one line', () => {
  expect('new value').toMatchSnapshot()
})
