import { expect, test } from '@jest/globals'

Reflect.set(globalThis, 'FEATURE_FLAG', true)

import { flagAtLoad } from './reads-flag'
import { trail } from './trail'
import './first'

trail.push('between')

import './second'

test('a module reads a global set above its import as it loads', () => {
  expect(flagAtLoad).toBe(true)
})

test('code between two imports runs between the two modules', () => {
  expect(trail).toEqual(['first', 'between', 'second'])
})
