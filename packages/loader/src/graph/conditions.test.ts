// Node's own resolution conditions as `nativeConditions` reads them from the process, and the
// conditions that tell the loader's resolution from Node's (`divergingConditions`).
import { expect, test } from 'provino'
import { divergingConditions } from '../internal/inline.ts'
import { nativeConditions } from './conditions.ts'

test('Node adds node, node-addons and, while require(esm) is on, module-sync', () => {
  expect(nativeConditions({ requireModule: true, flags: [] })).toEqual([
    'node',
    'node-addons',
    'module-sync',
  ])
  expect(nativeConditions({ requireModule: false, flags: [] })).toEqual(['node', 'node-addons'])
})

test('--no-addons drops node-addons, and each --conditions flag adds its value', () => {
  expect(
    nativeConditions({
      requireModule: true,
      flags: ['--no-addons', '--conditions=development', '-C', 'custom', '--conditions', 'x'],
    }),
  ).toEqual(['node', 'module-sync', 'development', 'custom', 'x'])
  expect(nativeConditions({ requireModule: false, flags: ['--no-addons', '--addons'] })).toEqual([
    'node',
    'node-addons',
  ])
})

test("this process's conditions follow process.features.require_module", () => {
  const requireModule = Reflect.get(process.features, 'require_module') === true
  expect(nativeConditions().includes('module-sync')).toBe(requireModule)
  expect(nativeConditions()).toContain('node')
})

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
