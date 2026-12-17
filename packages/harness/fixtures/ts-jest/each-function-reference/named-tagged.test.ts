import { expect, test } from '@jest/globals'

const f = (): number => 1

test.each`
  a
  ${f}
`('prints $a', ({ a }: Record<string, () => number>) => {
  expect(a?.()).toBe(1)
})
