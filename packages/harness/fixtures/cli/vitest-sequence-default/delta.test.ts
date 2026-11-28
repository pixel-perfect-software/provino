import { appendFileSync } from 'node:fs'

const mark = (text: string) => appendFileSync('order.txt', `${text}\n`)
mark('load delta')

describe('s1', () => {
  test('t1', () => mark('delta s1 t1'))
  test('t2', () => mark('delta s1 t2'))
  describe('inner a', () => {
    test('ia1', () => mark('delta inner-a ia1'))
    test('ia2', () => mark('delta inner-a ia2'))
    test('ia3', () => mark('delta inner-a ia3'))
  })
  test('t3', () => mark('delta s1 t3'))
  describe('inner b', () => {
    test('ib1', () => mark('delta inner-b ib1'))
    test('ib2', () => mark('delta inner-b ib2'))
  })
})

describe('s2', () => {
  test('u1', () => mark('delta s2 u1'))
  test('u2', () => mark('delta s2 u2'))
  test('u3', () => mark('delta s2 u3'))
})

test('top1', () => mark('delta top1'))
test('top2', () => mark('delta top2'))
