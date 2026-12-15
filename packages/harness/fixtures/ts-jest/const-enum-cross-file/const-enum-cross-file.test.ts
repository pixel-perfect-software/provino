import { describe, expect, jest, test } from '@jest/globals'
import { Mode } from './enums'
import { pick } from './use'

test('a const enum member is inlined in the importing file', () => {
  expect(pick(true)).toBe('a')
  expect(pick(false)).toBe('b')
})

test('a test reads the same member', () => {
  expect(Mode.B).toBe('b')
})
