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

// A copy that keeps the built-ins it knows and rebuilds any other object from its prototype, as
// jest-matcher-utils' `deepCyclicCopyReplaceable` does with the file's own classes.
const copyUnlessBuiltIn = (value: object): object =>
  [RegExp, Date, Map, Set, Array].includes(value.constructor as RegExpConstructor)
    ? value
    : Object.assign(Object.create(Object.getPrototypeOf(value) as object) as object, value)

test('reads the regular expression expect.stringMatching holds (string-matching-sample.txt)', () => {
  const given = /^jest/
  const fromRegExp = (expect.stringMatching(given) as unknown as { sample: RegExp }).sample
  const fromString = (expect.stringMatching('^jest') as unknown as { sample: RegExp }).sample
  const copied = copyUnlessBuiltIn(fromRegExp) as RegExp
  let tested: unknown
  try {
    tested = copied.test('jest is awesome')
  } catch (error) {
    tested = `${(error as Error).name}: ${(error as Error).message}`
  }
  capture('string-matching-sample.txt', {
    'a RegExp sample is a RegExp': fromRegExp instanceof RegExp,
    "its constructor is the file's RegExp": fromRegExp.constructor === RegExp,
    'it is not the one given': fromRegExp !== given,
    'a string sample is a RegExp': fromString instanceof RegExp,
    "its constructor is the file's RegExp too": fromString.constructor === RegExp,
    "a copy that keeps the file's built-ins still tests": tested,
  })
  expect({ e: 'jest is awesome' }).toEqual({ e: expect.stringMatching(/^jest/) })
})
