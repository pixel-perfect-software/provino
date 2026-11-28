import { appendFileSync } from 'node:fs'

const mark = (text: string) => appendFileSync('order.txt', `${text}\n`)
mark('load only')

test('a1', () => mark('a1'))
test.concurrent('c1', () => mark('c1'))
test.concurrent('c2', () => mark('c2'))
describe('d1', () => {
  test('x1', () => mark('d1 x1'))
  test('x2', () => mark('d1 x2'))
  test('x3', () => mark('d1 x3'))
})
test('a2', () => mark('a2'))
test('a3', () => mark('a3'))
describe('d2', () => {
  test('y1', () => mark('d2 y1'))
  test('y2', () => mark('d2 y2'))
})
test('a4', () => mark('a4'))
