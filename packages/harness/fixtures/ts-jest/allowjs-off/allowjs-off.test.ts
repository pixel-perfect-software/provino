import { describe, expect, jest, test } from '@jest/globals'
import { read } from './plain'

test('a JavaScript file runs as written', () => {
  expect(read()).toBe('real')
})
