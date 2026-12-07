// Neither file's extension is one a transform takes: each runs as written, as CommonJS.
const stored = require('./data/unknown-extension.test.ts.snap')
const settings = require('./data/settings.conf')

test('a required .snap file runs as CommonJS', () => {
  expect(stored).toEqual({ 'stored 1': '"one"' })
})

test('a required file of another unknown extension runs as CommonJS', () => {
  expect(settings).toEqual({ answer: 42 })
})
