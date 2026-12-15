import { describe, expect, jest, test } from '@jest/globals'
import { fail } from './thrower'

test('the stack names the original line and column', () => {
  let stack = ''
  try {
    fail()
  } catch (error) {
    stack = String((error as Error).stack)
  }
  const found = /thrower\.ts:(\d+):(\d+)/.exec(stack)
  expect(found?.slice(1, 3)).toEqual(['3', '9'])
})
