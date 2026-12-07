// `divergingConditions`: the conditions that tell the loader's resolution from Node's.
import { nativeConditions } from '@provino/policy'
import { environmentConditions } from '@provino/policy/behaviours'
import { expect, test } from 'provino'
import { divergingConditions } from './inline.ts'

test('divergingConditions is what one side has and the other lacks', () => {
  const native = ['node', 'node-addons', 'module-sync']
  expect(divergingConditions({ conditions: ['node', 'node-addons'] }, native)).toEqual(
    new Set(['module-sync']),
  )
  expect(divergingConditions({ conditions: ['browser'] }, native)).toEqual(
    new Set(['browser', 'node', 'node-addons', 'module-sync']),
  )
  expect(divergingConditions({ conditions: [...native] }, native)).toBeNull()
})

test('a native node project resolves as Node does: nothing diverges', () => {
  // A project with no dialect takes the neutral policy's conditions for its environment.
  const conditions = environmentConditions({ name: 'node' })
  expect(divergingConditions({ conditions })).toBeNull()
  expect(divergingConditions({ conditions }, nativeConditions())).toBeNull()
  // A DOM environment still resolves its own way, and is told apart.
  expect(
    divergingConditions({ conditions: environmentConditions({ name: 'jsdom' }) }),
  ).not.toBeNull()
})
