import { appendFileSync } from 'node:fs'

const mark = (text: string) => appendFileSync('order.txt', `${text}\n`)
mark('load only')

test('a1', () => mark('a1'))
test('a2', { concurrent: false }, () => mark('a2'))
test.concurrent('c1', () => mark('c1'))
test('s1', { concurrent: false }, () => mark('s1'))
test.concurrent('c2', () => mark('c2'))
test('a3', () => mark('a3'))
test('a4', { concurrent: false }, () => mark('a4'))
test('a5', () => mark('a5'))
describe('d1', () => {
  test('x1', () => mark('d1 x1'))
  test('x2', { concurrent: false }, () => mark('d1 x2'))
  test('x3', () => mark('d1 x3'))
})
