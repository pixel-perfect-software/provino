// An ES-only package with top-level await is imported, not required.
import value from 'tla-only'

test(`the package's top-level await settled: ${value}`, () => {
  expect(value).toBe('awaited at the top level')
})
