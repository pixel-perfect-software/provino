/** @provino-isolate realm */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

// One line per check, in the order given, in a file next to this one.
const capture = (name: string, checks: Record<string, unknown>): void => {
  writeFileSync(
    join(__dirname, name),
    `${Object.entries(checks)
      .map(([check, value]) => `${check}: ${String(value)}`)
      .join('\n')}\n`,
  )
}

test('reads what expect hands back (expect-values.txt)', () => {
  let thrown: unknown
  try {
    expect(1).toBe(2)
  } catch (error) {
    thrown = error
  }
  const error = thrown as Error
  capture('expect-values.txt', {
    'a thrown assertion error is an Error': thrown instanceof Error,
    'its constructor is Error': error.constructor === Error,
    "its constructor's parent is Error": Object.getPrototypeOf(error.constructor) === Error,
    'its constructor name': error.constructor.name,
    'its matcherResult is an Object':
      (thrown as { matcherResult?: unknown }).matcherResult instanceof Object,
    'expect is a Function': expect instanceof Function,
    'test is a Function': test instanceof Function,
    'describe is a Function': describe instanceof Function,
    'jest.fn() is a Function': jest.fn() instanceof Function,
    'expect.any(Number) is an Object': expect.any(Number) instanceof Object,
    'expect.objectContaining({}) is an Object': expect.objectContaining({}) instanceof Object,
    'expect.arrayContaining([]) is an Object': expect.arrayContaining([]) instanceof Object,
    'expect.getState() is an Object': expect.getState() instanceof Object,
  })
})
