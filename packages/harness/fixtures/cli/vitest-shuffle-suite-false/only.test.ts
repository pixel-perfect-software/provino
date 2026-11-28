import { appendFileSync } from 'node:fs'

const mark = (text: string) => appendFileSync('order.txt', `${text}\n`)
mark('load only')

describe('fixed', { shuffle: false }, () => {
  test('f1', () => mark('fixed f1'))
  test('f2', () => mark('fixed f2'))
  test('f3', () => mark('fixed f3'))
  describe('nested', () => {
    test('n1', () => mark('nested n1'))
    test('n2', () => mark('nested n2'))
    test('n3', () => mark('nested n3'))
  })
})
describe('free', () => {
  test('r1', () => mark('free r1'))
  test('r2', () => mark('free r2'))
  test('r3', () => mark('free r3'))
  test('r4', () => mark('free r4'))
})
test('top1', () => mark('top1'))
test('top2', () => mark('top2'))
test('top3', () => mark('top3'))
