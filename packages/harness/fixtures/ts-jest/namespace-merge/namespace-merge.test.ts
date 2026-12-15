import { describe, expect, jest, test } from '@jest/globals'
import { N } from './merged'

test('merged namespace blocks share their exports', () => {
  expect(N.getA()).toBe(1)
  expect(N.sum()).toBe(3)
})
