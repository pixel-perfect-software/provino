type Bag = Record<string, unknown>

// Babel's _interopRequireWildcard, as it is emitted for `import * as ns from '…'` in a CommonJS
// file: a value with no `__esModule` gets a fresh object holding its own enumerable keys (an
// accessor copied as one) and the value itself as `default`. An inherited key is left behind.
function interopRequireWildcard(value: unknown): Bag {
  const copy: Bag = Object.create(null)
  copy.default = value
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return copy
  for (const key in value as Bag) {
    if (key === 'default' || !Object.hasOwn(value, key)) continue
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor !== undefined && (descriptor.get || descriptor.set)) {
      Object.defineProperty(copy, key, descriptor)
    } else {
      copy[key] = (value as Bag)[key]
    }
  }
  return copy
}

// jest-mock's own keys on every mock function, sorted.
const OWN_KEYS = [
  '_isMockFunction',
  'getMockImplementation',
  'getMockName',
  'mock',
  'mockClear',
  'mockImplementation',
  'mockImplementationOnce',
  'mockName',
  'mockRejectedValue',
  'mockRejectedValueOnce',
  'mockReset',
  'mockResolvedValue',
  'mockResolvedValueOnce',
  'mockRestore',
  'mockReturnThis',
  'mockReturnValue',
  'mockReturnValueOnce',
  'whenCalledWith',
  'withImplementation',
]

jest.mock('./fn-module.cjs')
jest.mock('./other.cjs', () => jest.fn())

type Call = (...args: unknown[]) => unknown
type Configure = (value: unknown) => unknown

test('an automocked module whose value is a function keeps its methods through the wildcard interop', () => {
  const ns = interopRequireWildcard(require('./fn-module.cjs'))
  expect(typeof ns.mockReturnValue).toBe('function')
  ;(ns.mockReturnValue as Configure)('mocked')
  expect((ns.default as Call)('a')).toBe('mocked')
  expect((ns.default as { mock: { calls: unknown[][] } }).mock.calls).toEqual([['a']])
  // The copied `mock` accessor and `_isMockFunction` read the mock, not the copy.
  expect((ns.mock as { calls: unknown[][] }).calls).toEqual([['a']])
  expect(ns).toHaveBeenCalledWith('a')
  ;(ns.mockClear as Call)()
  expect((ns.default as { mock: { calls: unknown[][] } }).mock.calls).toEqual([])
  expect(ns._isMockFunction).toBe(true)
})

test('a factory that returns a mock function keeps its methods through the wildcard interop', () => {
  const ns = interopRequireWildcard(require('./other.cjs'))
  expect(typeof ns.mockReturnValue).toBe('function')
  ;(ns.mockReturnValueOnce as Configure)('once')
  ;(ns.mockReturnValue as Configure)('always')
  expect((ns.default as Call)()).toBe('once')
  expect((ns.default as Call)()).toBe('always')
  expect((ns.getMockName as Call)()).toBe('jest.fn()')
  expect((ns.mock as { calls: unknown[][] }).calls).toEqual([[], []])
})

test('the automocked module value has every method as an own key', () => {
  expect(Object.keys(require('./fn-module.cjs')).sort()).toEqual(OWN_KEYS)
})

test("the factory's mock function has every method as an own key", () => {
  expect(Object.keys(require('./other.cjs')).sort()).toEqual(OWN_KEYS)
})
