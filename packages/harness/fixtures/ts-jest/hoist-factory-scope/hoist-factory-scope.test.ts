import { describe, expect, jest, test } from '@jest/globals'
import { n } from './dep'

jest.mock('./dep', () => ({ n: answer() }))

function answer(): number {
  return 42
}

test('the factory reads a function declared below it', () => {
  expect(n).toBe(42)
})
