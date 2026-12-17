import { describe, expect, test } from '@jest/globals'

describe('a table built by mapping an array that holds a function', () => {
  const fn = (): void => {}
  const array: unknown[] = [1, 0, '', undefined, null, NaN, fn, { foo: 'bar' }, ['foo']]
  const testRows = array.map((item) => [item])

  test.each(testRows)('returns true when array contains given value: %s', (value: unknown) => {
    expect(array.includes(value)).toBe(true)
  })
})
