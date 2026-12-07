// The larger file, so the first on the worker: it loads the package that raises the limit.
// padding so this file sorts first by size padding so this file sorts first by size padding so this file sorts first by size padding so this file sorts first by size padding so this file sorts first by size padding so this file sorts first by size padding so this file sorts first by size padding so this file sorts first by size
const limiter = require('limiter') as { readonly raised: number }

test('a file that loads the package sees the limit it raised', () => {
  expect(limiter.raised).toBe(Infinity)
  expect(Error.stackTraceLimit).toBe(Infinity)
})
