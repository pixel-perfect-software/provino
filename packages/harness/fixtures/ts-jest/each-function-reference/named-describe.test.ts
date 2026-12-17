import { describe, expect, test } from '@jest/globals'

const f = (): number => 1

describe.each([{ fn: f }])('prints $fn', ({ fn }) => {
  test.each([[1]])('calls it for %p', (value: number) => {
    expect(fn()).toBe(value)
  })
})
