import { describe, expect, jest, test } from '@jest/globals'
import { Calc, calls } from './calc'

test('a method decorator wraps the method', () => {
  expect(new Calc().double(4)).toBe(8)
  expect(calls).toEqual(['double(4)'])
})

test('an accessor member reads and writes through its accessor', () => {
  const calc = new Calc()
  expect(calc.total).toBe(10)
  calc.total = 12
  expect(calc.total).toBe(12)
})
