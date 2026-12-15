import { describe, expect, jest, test } from '@jest/globals'
import { Base } from './base'

class Child extends Base {
  x = 5
}

test('a field initializer assigns, so the base setter runs', () => {
  expect(new Child().log).toEqual([5])
})
