import { expect, test } from '@jest/globals'

const cases: unknown[][] = [['a'], [undefined], [NaN], [null], [{ k: -1 }], [[1, 2]]]

test.each(cases)('a table of literals: %s', (value: unknown) => {
  expect(value).toBe(value)
})
