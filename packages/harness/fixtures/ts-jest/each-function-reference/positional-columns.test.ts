import { expect, test } from '@jest/globals'

function helperA(): string {
  return 'a'
}
function helperB(): string {
  return 'b'
}

test.each([
  ['first', helperA],
  ['second', helperB],
] as const)('runs %s', (_name, helper) => {
  expect(typeof helper).toBe('function')
})
