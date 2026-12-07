const { writeFileSync } = require('node:fs') as typeof import('node:fs')
const { join } = require('node:path') as typeof import('node:path')
const { pathToFileURL } = require('node:url') as typeof import('node:url')

jest.mock('./mocked', () => ({ which: 'mocked' }))

type Statics = Record<string, unknown> & { createRequire: (path: string | URL) => NodeJS.Require }
// biome-ignore lint/style/useNodejsImportProtocol: the bare name is what the test observes
const Module = require('module') as Statics & (new (id: string) => object)
const parent = Object.getPrototypeOf(Module) as Statics & (new (id: string) => object)

const lines: string[] = []
const note = (name: string, value: unknown): unknown => {
  lines.push(`${name}: ${String(value)}`)
  return value
}

const outcome = (run: () => unknown): string => {
  try {
    return `returned ${typeof run()}`
  } catch (thrown) {
    const error = thrown as Error & { code?: string }
    return `${error.name} ${error.code ?? '-'}: ${error.message}`
  }
}

afterAll(() => {
  writeFileSync(join(__dirname, 'observations.txt'), `${lines.join('\n')}\n`)
})

test("require('module') and require('node:module') give one value", () => {
  expect(note('same for both specifiers', require('node:module') === Module)).toBe(true)
})

test("its prototype is Node's Module, with Node's createRequire", () => {
  expect(note('prototype is a function', typeof parent === 'function')).toBe(true)
  expect(note('prototype has createRequire', typeof parent.createRequire)).toBe('function')
  expect(note('prototype is its own Module', parent.Module === parent)).toBe(true)
  expect(note('an instance is one of the prototype', new Module('x') instanceof parent)).toBe(true)
})

test('Module.Module is the class itself', () => {
  expect(note('Module.Module', Module.Module === Module)).toBe(true)
})

test("its statics are Node's but for createRequire and syncBuiltinESMExports", () => {
  for (const key of ['_load', '_resolveFilename', 'builtinModules', '_extensions', 'globalPaths']) {
    expect(note(`static ${key} is Node's`, Module[key] === parent[key])).toBe(true)
  }
  expect(note("createRequire is Node's", Module.createRequire === parent.createRequire)).toBe(false)
  expect(
    note(
      "syncBuiltinESMExports is Node's",
      Module.syncBuiltinESMExports === parent.syncBuiltinESMExports,
    ),
  ).toBe(false)
  expect(
    note(
      'syncBuiltinESMExports returns',
      outcome(() => (Module.syncBuiltinESMExports as () => unknown)()),
    ),
  ).toBe('returned undefined')
})

test('a destructured createRequire is the same function', () => {
  const { createRequire } = require('node:module') as Statics
  expect(note('destructured createRequire', createRequire === Module.createRequire)).toBe(true)
})

test("a module createRequire loads is the instance the file's require gives", () => {
  const required = Module.createRequire(__filename)('./dep')
  expect(note('createRequire gives the same instance', required === require('./dep.ts'))).toBe(true)
})

test('a mock applies through createRequire', () => {
  const mocked = Module.createRequire(__filename)('./mocked') as { which: string }
  expect(note('mocked through createRequire', mocked.which)).toBe('mocked')
})

test('createRequire takes a file URL and a file URL string', () => {
  const url = pathToFileURL(__filename)
  expect(note('from a URL', Module.createRequire(url)('./dep') === require('./dep.ts'))).toBe(true)
  expect(
    note('from a URL string', Module.createRequire(url.href)('./dep') === require('./dep.ts')),
  ).toBe(true)
})

test('its require resolves as the file does', () => {
  const required = Module.createRequire(__filename)
  expect(note('resolve', required.resolve('./dep') === require.resolve('./dep'))).toBe(true)
})

test('a relative path is refused', () => {
  const result = note(
    'relative path',
    outcome(() => Module.createRequire('relative.js')),
  )
  expect(result).toMatch(/^TypeError ERR_INVALID_ARG_TYPE: /)
})

test("another file's require('module') is the same class", () => {
  const dep = require('./dep.ts') as { moduleClass: unknown }
  expect(note('same class in another file', dep.moduleClass === Module)).toBe(true)
})

test('customization hooks throw', () => {
  for (const name of ['register', 'registerHooks']) {
    const hook = Module[name] as ((...args: unknown[]) => unknown) | undefined
    note(name, hook === undefined ? 'absent' : outcome(() => hook('./hooks.mjs')))
  }
  expect(lines.some((line) => line.startsWith('register: Error'))).toBe(true)
})
