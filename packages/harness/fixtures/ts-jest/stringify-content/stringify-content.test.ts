import { describe, expect, jest, test } from '@jest/globals'
test('a matching file is its own source as a string', () => {
  const loaded: unknown = jest.requireActual('./note.content')
  expect(typeof loaded).toBe('string')
  expect(String(loaded)).toContain("secret: string = 'kept as text'")
})
