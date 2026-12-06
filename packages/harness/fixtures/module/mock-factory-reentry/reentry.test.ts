const mockTrace: string[] = []

jest.mock('./config.cjs', () => {
  mockTrace.push('factory')
  return jest.requireActual('./impl.cjs')
})

jest.mock('./loop.cjs', () => require('./loop.cjs'))

test('a factory whose actual module requires the mocked one runs again inside', () => {
  const config = require('./config.cjs')
  expect(config.name).toBe('impl')
  expect(mockTrace).toEqual(['factory', 'factory'])
})

test('the inner require gets the partly loaded actual module, the same object', () => {
  const config = require('./config.cjs')
  expect(config.seenConfig).toBe(config)
  expect(config.seenKeys).toEqual([])
})

test('a later require reuses the stored value and runs no factory', () => {
  const config = require('./config.cjs')
  expect(config).toBe(require('./impl.cjs'))
  expect(mockTrace).toEqual(['factory', 'factory'])
})

test('a factory that requires its own module with no end overflows the stack', () => {
  let caught: unknown
  try {
    require('./loop.cjs')
  } catch (error) {
    caught = error
  }
  expect((caught as Error).name).toBe('RangeError')
  expect((caught as Error).message).toBe('Maximum call stack size exceeded')
})
