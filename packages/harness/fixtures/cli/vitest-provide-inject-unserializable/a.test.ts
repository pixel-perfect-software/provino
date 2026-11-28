import { inject } from 'vitest'

test('a rejected value was never provided', () => {
  expect(inject('callback' as never)).toBeUndefined()
})
