import { greet } from '../src/shared.js'

test('greets in the environment that set LOUD', () => {
  expect(greet('ada')).toBe('hello ada')
  expect((globalThis as { LOUD?: unknown }).LOUD).toBe('ENV!')
})
