// `expect.extractExpectedAssertionsErrors`, which jest-circus's adapter calls on the `@jest/expect`
// module at the end of a test (`jestAdapterInit.ts`'s `_addExpectedAssertionErrors`), as
// expect 30.5.2's `extractExpectedAssertionsErrors.ts` and `index.ts` define it: one entry per
// `expect.assertions(n)` not met and per `expect.hasAssertions()` with none made, read from the
// matcher state's counters, then the four counters reset. The two message texts are the engine's
// own (`vendor/jest-expect/messages.ts`), and the entry's error is the one `assertions` or
// `hasAssertions` made, with that text as its message.
import type { createExpect } from '@provino/expect'
import { assertionCount, noAssertions } from './vendor/jest-expect/messages.ts'
import type { ExpectedAssertionsErrors } from './vendor/jest-expect/types.ts'

type Expect = ReturnType<typeof createExpect>

const KEY = 'extractExpectedAssertionsErrors'

/**
 * Puts `extractExpectedAssertionsErrors` on `expect`, once: Jest assigns it to the `expect` the
 * globals and `@jest/expect` share. The worker's registry snapshot (taken after the globals
 * factory) keeps it, so this runs when the worker boots.
 */
export function installExtractExpectedAssertionsErrors(expect: Expect): void {
  if (Object.hasOwn(expect, KEY)) return
  Object.defineProperty(expect, KEY, {
    value: (): ExpectedAssertionsErrors => extract(expect),
    writable: true,
    configurable: true,
    enumerable: true,
  })
}

function extract(expect: Expect): ExpectedAssertionsErrors {
  const result: ExpectedAssertionsErrors = []
  const {
    assertionCalls,
    expectedAssertionsNumber,
    expectedAssertionsNumberError,
    isExpectingAssertions,
    isExpectingAssertionsError,
  } = expect.getState()
  expect.setState({
    assertionCalls: 0,
    expectedAssertionsNumber: null,
    isExpectingAssertions: false,
    numPassingAsserts: 0,
  })
  if (typeof expectedAssertionsNumber === 'number' && assertionCalls !== expectedAssertionsNumber) {
    // Jest writes the message onto the error `expect.assertions` kept, so its stack is that call's.
    const error = expectedAssertionsNumberError ?? new Error()
    error.message = assertionCount(expectedAssertionsNumber, assertionCalls)
    result.push({
      actual: assertionCalls.toString(),
      error,
      expected: expectedAssertionsNumber.toString(),
    })
  }
  if (isExpectingAssertions && assertionCalls === 0) {
    const error = isExpectingAssertionsError ?? new Error()
    error.message = noAssertions()
    result.push({ actual: 'none', error, expected: 'at least one' })
  }
  return result
}
