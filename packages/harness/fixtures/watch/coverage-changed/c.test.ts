const { c } = require('./src/c.ts') as { c: number }

test('c', () => {
  expect(c).toBeGreaterThan(0)
})
