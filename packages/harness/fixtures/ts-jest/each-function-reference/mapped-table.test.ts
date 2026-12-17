import { describe, expect, test } from '@jest/globals'

describe('a table made by mapping values that hold a function', () => {
  const noop = (): void => {}
  const values: unknown[] = [1, 'a', null, noop]
  const rows = values.map((value) => [value])

  test.each(rows)('prints %s', (value: unknown) => {
    expect(values.includes(value)).toBe(true)
  })
})
