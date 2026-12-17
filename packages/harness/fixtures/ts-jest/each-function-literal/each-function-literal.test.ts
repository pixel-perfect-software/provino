import { describe, expect, test } from '@jest/globals'
import { double } from './lib'

test.each([[() => {}], [function () {}]])('array %s', (fn) => {
  expect(typeof fn).toBe('function')
  expect(double(2)).toMatchSnapshot()
})

test.each([{ name: (): void => {} }])('object $name', ({ name }) => {
  expect(typeof name).toBe('function')
})

describe.each([[(): void => {}]])('describe %s', (fn) => {
  test('inner', () => {
    expect(typeof fn).toBe('function')
  })
})

test.each`
  fn
  ${() => {}}
  ${function () {}}
`('template $fn', ({ fn }) => {
  expect(typeof fn).toBe('function')
})
