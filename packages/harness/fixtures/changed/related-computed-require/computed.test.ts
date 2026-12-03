// The path is built at run time, so no static extractor reads it as an edge.
const { value } = require(['./src', 'computed'].join('/')) as { value: number }

test('loads src/computed by a computed path', () => {
  expect(typeof value).toBe('number')
})
