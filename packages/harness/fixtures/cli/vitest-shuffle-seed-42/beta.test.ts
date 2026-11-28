import { appendFileSync } from 'node:fs'

const mark = (text: string) => appendFileSync('order.txt', `${text}\n`)
mark('load beta')

describe('s1', () => {
  test('t1', () => mark('beta s1 t1'))
  test('t2', () => mark('beta s1 t2'))
  describe('inner a', () => {
    test('ia1', () => mark('beta inner-a ia1'))
    test('ia2', () => mark('beta inner-a ia2'))
    test('ia3', () => mark('beta inner-a ia3'))
  })
  test('t3', () => mark('beta s1 t3'))
  describe('inner b', () => {
    test('ib1', () => mark('beta inner-b ib1'))
    test('ib2', () => mark('beta inner-b ib2'))
  })
})

describe('s2', () => {
  test('u1', () => mark('beta s2 u1'))
  test('u2', () => mark('beta s2 u2'))
  test('u3', () => mark('beta s2 u3'))
})

test('top1', () => mark('beta top1'))
test('top2', () => mark('beta top2'))
test('top3', () => mark('beta top3'))
