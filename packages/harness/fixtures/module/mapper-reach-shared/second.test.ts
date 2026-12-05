// The second file on the worker: every package that requires the mapped name gets the mapped copy.
type Tiny = { readonly version: string }

const tiny = require('tiny') as Tiny

test('the test file gets the mapped copy', () => {
  expect(tiny.version).toBe('mapped')
})

test('a package that requires the mapped name gets the same mapped copy', () => {
  const consumer = require('tiny-consumer') as { readonly tiny: Tiny }
  expect(consumer.tiny.version).toBe('mapped')
  expect(consumer.tiny).toBe(tiny)
})

test('a package two packages away gets the same mapped copy', () => {
  const outer = require('tiny-outer') as { readonly tiny: Tiny }
  expect(outer.tiny.version).toBe('mapped')
  expect(outer.tiny).toBe(tiny)
})

test('a package that requires a subpath of the mapped name gets the mapped file', () => {
  const subpath = require('tiny-subpath') as { readonly extra: { readonly from: string } }
  expect(subpath.extra.from).toBe('mapped')
  expect(subpath.extra).toBe(require('tiny/extra'))
})
