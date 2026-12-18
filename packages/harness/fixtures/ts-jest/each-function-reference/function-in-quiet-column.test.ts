import { expect, test } from '@jest/globals'

function helperA(): string {
  return 'a'
}
function helperB(): string {
  return 'b'
}
const arrow = (): string => 'c'

test.each([
  [helperA, 'one'],
  [helperB, 'two'],
  [arrow, 'three'],
] as const)('%# %p %s', (helper, label) => {
  expect(typeof helper).toBe('function')
  expect(label.length).toBeGreaterThan(0)
})
