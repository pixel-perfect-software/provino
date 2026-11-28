import { appendFileSync } from 'node:fs'

const mark = (text: string) => appendFileSync('order.txt', `${text}\n`)
mark('load gamma')

describe('s1', () => {
  test('t1', () => mark('gamma s1 t1'))
  test('t2', () => mark('gamma s1 t2'))
  describe('inner a', () => {
    test('ia1', () => mark('gamma inner-a ia1'))
    test('ia2', () => mark('gamma inner-a ia2'))
    test('ia3', () => mark('gamma inner-a ia3'))
  })
  test('t3', () => mark('gamma s1 t3'))
  describe('inner b', () => {
    test('ib1', () => mark('gamma inner-b ib1'))
    test('ib2', () => mark('gamma inner-b ib2'))
  })
})

describe('s2', () => {
  test('u1', () => mark('gamma s2 u1'))
  test('u2', () => mark('gamma s2 u2'))
  test('u3', () => mark('gamma s2 u3'))
})

test('top1', () => mark('gamma top1'))
test('top2', () => mark('gamma top2'))
test('top3', () => mark('gamma top3'))
test('top4', () => mark('gamma top4'))
