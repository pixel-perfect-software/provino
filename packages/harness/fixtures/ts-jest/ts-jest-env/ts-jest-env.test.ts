import { describe, expect, jest, test } from '@jest/globals'
test('TS_JEST is set', () => {
  expect(process.env.TS_JEST).toBe('1')
})
