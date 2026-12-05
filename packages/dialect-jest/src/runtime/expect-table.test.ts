import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stripVTControlCharacters } from 'node:util'
import { createBehaviourLoader, isModuleRef } from '@provino/policy'
import { jestExpectPolicy } from '../expect-policy.ts'
import { jestExpectTable } from './expect-table.ts'
import { setUpJestExpect } from './internal/test-support.ts'

/** Jest 30.5's instance matchers (Track 7 F2) without the 4 snapshot ones (T7.10), sorted. */
const JEST_MATCHERS = [
  'toBe',
  'toBeCloseTo',
  'toBeDefined',
  'toBeFalsy',
  'toBeGreaterThan',
  'toBeGreaterThanOrEqual',
  'toBeInstanceOf',
  'toBeLessThan',
  'toBeLessThanOrEqual',
  'toBeNaN',
  'toBeNull',
  'toBeTruthy',
  'toBeUndefined',
  'toContain',
  'toContainEqual',
  'toEqual',
  'toHaveBeenCalled',
  'toHaveBeenCalledTimes',
  'toHaveBeenCalledWith',
  'toHaveBeenLastCalledWith',
  'toHaveBeenNthCalledWith',
  'toHaveLastReturnedWith',
  'toHaveLength',
  'toHaveNthReturnedWith',
  'toHaveProperty',
  'toHaveReturned',
  'toHaveReturnedTimes',
  'toHaveReturnedWith',
  'toMatch',
  'toMatchObject',
  'toStrictEqual',
  'toThrow',
]

/**
 * Removed in Jest 30 (#14632); Vitest keeps them. The table registers them as Jest 29.7 did, a
 * leniency of Provino's own (D249, DV242), so a project written for Jest 29 runs.
 */
const REMOVED_ALIASES = [
  'toBeCalled',
  'toBeCalledTimes',
  'toBeCalledWith',
  'lastCalledWith',
  'nthCalledWith',
  'toReturn',
  'toReturnTimes',
  'toReturnWith',
  'lastReturnedWith',
  'nthReturnedWith',
  'toThrowError',
]

const SNAPSHOT_MATCHERS = [
  'toMatchInlineSnapshot',
  'toMatchSnapshot',
  'toThrowErrorMatchingInlineSnapshot',
  'toThrowErrorMatchingSnapshot',
]

test('the table has Jest 30.5`s 32 matchers in order of registration, its 4 snapshot ones, then Jest 29`s aliases', () => {
  const { matchers } = jestExpectTable()
  const names = Object.keys(matchers)
  assert.deepEqual(
    names.toSorted(),
    [...JEST_MATCHERS, ...SNAPSHOT_MATCHERS, ...REMOVED_ALIASES].toSorted(),
  )
  assert.equal(names[0], 'toBe')
  assert.equal(names[31], 'toThrow')
  assert.deepEqual(names.slice(32, 36).toSorted(), SNAPSHOT_MATCHERS)
  assert.deepEqual(names.slice(36).toSorted(), REMOVED_ALIASES.toSorted())
  assert.equal(names.includes('toMatchFileSnapshot'), false, 'that one is Vitest`s')
})

test('each Jest 29 alias is a matcher of its own that names itself, as in Jest 29.7', (t) => {
  const { expect } = setUpJestExpect(t)
  const { matchers } = jestExpectTable()
  for (const alias of REMOVED_ALIASES) {
    assert.equal(typeof matchers[alias], 'function', alias)
  }
  const never = () => {}
  // `expect` reads the names at runtime here, as `extend` would add them.
  type Calls = (...args: unknown[]) => void
  const aliasOf = (value: unknown, name: string): Calls =>
    (expect(value) as unknown as Record<string, Calls>)[name] as Calls
  const message = (run: () => void): string => {
    try {
      run()
    } catch (error) {
      return stripVTControlCharacters((error as Error).message)
    }
    throw new Error('it did not fail')
  }
  assert.match(
    message(() => aliasOf(never, 'toThrowError')()),
    /^expect\(received\)\.toThrowError\(\)\n\nReceived function did not throw$/,
  )
})

test('toThrow has a promise form; the asymmetric tables match index.ts', () => {
  const table = jestExpectTable()
  assert.deepEqual(Object.keys(table.promiseMatchers), [
    'toThrow',
    'toThrowErrorMatchingSnapshot',
    'toThrowErrorMatchingInlineSnapshot',
    'toThrowError',
  ])
  assert.notEqual(table.promiseMatchers.toThrow, table.matchers.toThrow)
  assert.deepEqual(Object.keys(table.asymmetric).toSorted(), [
    'any',
    'anything',
    'arrayContaining',
    'arrayOf',
    'closeTo',
    'objectContaining',
    'stringContaining',
    'stringMatching',
  ])
  assert.deepEqual(Object.keys(table.asymmetricNot).toSorted(), [
    'arrayContaining',
    'arrayOf',
    'closeTo',
    'objectContaining',
    'stringContaining',
    'stringMatching',
  ])
})

test('the policy`s matcherTable loads jestExpectTable through the behaviour loader', async () => {
  const ref = jestExpectPolicy.matcherTable
  assert.ok(ref !== null && isModuleRef(ref))
  const factory = await createBehaviourLoader().load(ref)
  assert.equal(factory, jestExpectTable)
})

test('the messages are Jest`s', () => {
  const { messages } = jestExpectTable()
  assert.equal(messages.tooManyArguments(), 'Expect takes at most one argument.')
  assert.equal(
    stripVTControlCharacters(
      messages.rejectedInsteadOfResolved(
        { matcherName: 'toBe', isNot: false, promise: 'resolves' },
        1,
      ),
    ),
    'expect(received).resolves.toBe()\n\nReceived promise rejected instead of resolved\nRejected to value: 1',
  )
})

test('extend`s asymmetric forms share one class per registration, as in Jest', (t) => {
  const { expect } = setUpJestExpect(t)
  expect.extend({
    toBeWithin: (received: number, low: number, high: number) => ({
      pass: received >= low && received <= high,
      message: () => '',
    }),
  })
  // `extend` adds the names at runtime, so `expect` reads them as `unknown`.
  type Builder = (low: number, high: number) => object
  const within = expect.toBeWithin as Builder
  const notWithin = expect.not.toBeWithin as Builder
  const a = within(1, 2)
  const b = within(1, 2)
  assert.equal(a.constructor, b.constructor)
  assert.equal(notWithin(1, 2).constructor, a.constructor)
  expect({ x: a }).toStrictEqual({ x: b })
})
