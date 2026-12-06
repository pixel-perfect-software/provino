// Each title is what the edge got.
import { createRequire } from 'node:module'
import { basename } from 'node:path'
import entry from 'dual'

const created = createRequire(import.meta.url)
const loaded = created('dual') as string
const resolved = basename(created.resolve('dual'))
const resolvedFromPaths = basename(created.resolve('dual', { paths: ['.'] }))

test(`the file's own import gets ${entry}`, () => {
  expect(typeof entry).toBe('string')
})
test(`createRequire(import.meta.url)('dual') gets ${loaded}`, () => {
  expect(typeof loaded).toBe('string')
})
test(`its resolve('dual') names ${resolved}`, () => {
  expect(typeof resolved).toBe('string')
})
test(`its resolve('dual', { paths }) names ${resolvedFromPaths}`, () => {
  expect(typeof resolvedFromPaths).toBe('string')
})
