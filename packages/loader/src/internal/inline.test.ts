// `divergingConditions`: the conditions that tell the loader's resolution from Node's.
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
