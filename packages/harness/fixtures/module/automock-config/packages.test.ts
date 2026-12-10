type Pkg = { greet: () => unknown; KIND: string }

test('Node built-ins are never automocked', () => {
  // biome-ignore lint/style/useNodejsImportProtocol: the bare name is the case under test
  const fs: { readFileSync: unknown } = require('fs')
  const path: { join: (...parts: string[]) => string } = require('node:path')
  expect(jest.isMockFunction(fs.readFileSync)).toBe(false)
  expect(jest.isMockFunction(path.join)).toBe(false)
  expect(path.join('a', 'b')).toBe('a/b')
})

test('a package under node_modules is automocked and requireActual gives the real one', () => {
  const auto: Pkg = require('stub-auto')
  expect(jest.isMockFunction(auto.greet)).toBe(true)
  expect(auto.greet()).toBeUndefined()
  expect(auto.KIND).toBe('auto')
  const real: Pkg = jest.requireActual('stub-auto')
  expect(jest.isMockFunction(real.greet)).toBe(false)
  expect(real.greet()).toBe('real auto')
})

test('a package unmockedModulePathPatterns names stays real', () => {
  const keep: Pkg = require('stub-keep')
  expect(jest.isMockFunction(keep.greet)).toBe(false)
  expect(keep.greet()).toBe('real keep')
})

test('a setupFilesAfterEnv file that requires the module is automocked as well', () => {
  expect((globalThis as { afterEnvSaw?: unknown }).afterEnvSaw).toEqual({
    authorizeIsMock: true,
    limit: 5,
  })
})
