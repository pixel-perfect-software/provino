import { describe, expect, jest, test } from '@jest/globals'
import { off, on } from './use'

test('members of a declaration-only const enum are inlined', () => {
  expect(on).toBe(1)
  expect(off).toBe(0)
})
