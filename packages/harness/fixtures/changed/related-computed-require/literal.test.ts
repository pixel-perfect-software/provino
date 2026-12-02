const { value } = require('./src/literal.ts') as { value: number }

test('loads src/literal by a string', () => {
  expect(typeof value).toBe('number')
})
