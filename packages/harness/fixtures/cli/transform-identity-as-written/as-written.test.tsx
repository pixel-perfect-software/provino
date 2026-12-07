// The transformer returns this file as it is, so nothing moves: `early` is required before
// `jest.mock` runs, and the factory first runs at `late`'s `require`, after `value` is 42.
const early = require('./dep.tsx')

let value = 0
jest.mock('./dep.tsx', () => ({ mocked: true, value }))
value = 42

const late = require('./dep.tsx')

test('a require above jest.mock gets the real module', () => {
  expect(early).toEqual({ real: true })
})

test('a require below jest.mock gets the mock, and the factory reads a variable set before it', () => {
  expect(late).toEqual({ mocked: true, value: 42 })
})
