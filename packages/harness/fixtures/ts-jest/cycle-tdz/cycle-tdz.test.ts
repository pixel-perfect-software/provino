import { describe, expect, jest, test } from '@jest/globals'
import { fromB, value } from './a'

test('a cyclic read during evaluation sees the unset export', () => {
  expect(fromB).toBe('undefined')
  expect(value).toBe('a')
})
