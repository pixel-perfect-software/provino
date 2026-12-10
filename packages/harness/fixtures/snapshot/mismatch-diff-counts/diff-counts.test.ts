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

test('a nested object', () => {
  expect({ a: { b: 1 } }).toMatchSnapshot()
})

test('an empty first line that is unchanged', () => {
  expect('\nbar').toMatchSnapshot()
})

test('markup', () => {
  expect({
    $$typeof: Symbol.for('react.test.json'),
    type: 'div',
    props: {},
    children: [
      { $$typeof: Symbol.for('react.test.json'), type: 'span', props: {}, children: ['hi'] },
    ],
  }).toMatchSnapshot()
})
