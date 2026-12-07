// Node's own resolution conditions as `nativeConditions` reads them from the process.
import { expect, test } from 'provino'
import { nativeConditions, parseNodeOptions } from './node-conditions.ts'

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

test('NODE_OPTIONS is tokenised as Node does: double quotes group and are dropped', () => {
  expect(parseNodeOptions('--conditions="dev"')).toEqual(['--conditions=dev'])
  expect(parseNodeOptions('  -C   x --no-addons ')).toEqual(['-C', 'x', '--no-addons'])
  expect(parseNodeOptions('--title="a b" --x')).toEqual(['--title=a b', '--x'])
  expect(parseNodeOptions('"--conditions=a\\"b"')).toEqual(['--conditions=a"b'])
  expect(
    nativeConditions({
      requireModule: false,
      flags: parseNodeOptions('--conditions="dev" -C x'),
    }),
  ).toEqual(['node', 'node-addons', 'dev', 'x'])
})

test('a command-line --addons beats NODE_OPTIONS --no-addons, and the reverse', () => {
  const fromEnv = parseNodeOptions('--no-addons')
  expect(nativeConditions({ requireModule: false, flags: [...fromEnv, '--addons'] })).toEqual([
    'node',
    'node-addons',
  ])
  expect(
    nativeConditions({
      requireModule: false,
      flags: [...parseNodeOptions('--addons'), '--no-addons'],
    }),
  ).toEqual(['node'])
})

test("this process's conditions follow process.features.require_module", () => {
  const requireModule = Reflect.get(process.features, 'require_module') === true
  expect(nativeConditions().includes('module-sync')).toBe(requireModule)
  expect(nativeConditions()).toContain('node')
})
