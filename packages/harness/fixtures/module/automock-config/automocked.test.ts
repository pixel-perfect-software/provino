type Fn = ((...args: unknown[]) => unknown) & {
  mock: { calls: unknown[][] }
  mockReturnValue: (value: unknown) => unknown
}
type Utils = { authorize: Fn; LIMIT: number; nested: { run: Fn } }

const utils: Utils = require('./utils.cjs')

test('a required module is automocked by the config alone', () => {
  expect(jest.isMockFunction(utils.authorize)).toBe(true)
  expect(utils.authorize.mock).toBeTruthy()
  expect(utils.authorize()).toBeUndefined()
  // The setup file's own call is the first: its require and this file's share one mock.
  expect(utils.authorize.mock.calls).toEqual([[], []])
  utils.authorize.mockReturnValue('configured')
  expect(utils.authorize()).toBe('configured')
})

test('a non-function value is kept and a nested function is mocked', () => {
  expect(utils.LIMIT).toBe(5)
  expect(jest.isMockFunction(utils.nested.run)).toBe(true)
  expect(utils.nested.run()).toBeUndefined()
})

test('createMockFromModule builds the same mock shape', () => {
  const built: Utils = jest.createMockFromModule('./utils.cjs')
  expect(built).not.toBe(utils)
  expect(jest.isMockFunction(built.authorize)).toBe(true)
  expect(built.LIMIT).toBe(5)
})

test('requireActual gives the real module', () => {
  const real: Utils = jest.requireActual('./utils.cjs')
  expect(jest.isMockFunction(real.authorize)).toBe(false)
  expect(real.authorize()).toBe('real authorize')
})

test('a setup file that requires the module is automocked as well', () => {
  expect((globalThis as { setupSaw?: unknown }).setupSaw).toEqual({
    authorizeIsMock: true,
    authorize: undefined,
    limit: 5,
  })
})
