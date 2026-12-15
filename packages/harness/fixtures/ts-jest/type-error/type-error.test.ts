import { describe, expect, jest, test } from '@jest/globals'
const n: number = 'not a number'

test('never runs', () => {
  expect(n).toBe('not a number')
})
