import { describe, expect, jest, test } from '@jest/globals'
import * as fn from './fn'

test('a namespace import is the module.exports function', () => {
  expect(fn()).toBe('fn')
  expect(fn.extra).toBe(1)
})
