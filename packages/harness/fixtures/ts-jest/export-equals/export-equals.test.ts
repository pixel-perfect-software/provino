import { describe, expect, jest, test } from '@jest/globals'
import thing from './thing'
import required = require('./thing')

test('export = is the module value', () => {
  expect(thing.n).toBe(1)
  expect(required.name).toBe('thing')
  expect(thing).toBe(required)
})
