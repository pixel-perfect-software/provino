import { expect, test } from '@jest/globals'

const f = (): number => 1
function g(): number {
  return 2
}

test.each([[f], [g]])('prints %p', (fn: () => number) => {
  expect(typeof fn).toBe('function')
})
