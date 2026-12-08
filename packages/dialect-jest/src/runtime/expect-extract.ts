// `expect.extractExpectedAssertionsErrors`, which jest-circus's adapter calls on the `@jest/expect`
// module at the end of a test (`jestAdapterInit.ts`), as expect 30.5.2's
// `extractExpectedAssertionsErrors.ts` and `index.ts` define it: one entry per `expect.assertions(n)`
// not met and per `expect.hasAssertions()` with none made, read from the matcher state's counters,
// then the four counters reset. The two message texts are the engine's own
// (`vendor/jest-expect/messages.ts`), and the entry's error is the one `assertions` or
// `hasAssertions` made, with that text as its message.
//
// It reads and resets through `getState()`/`setState()` (the current test's state), while
// `expect.assertions()` writes through `source.live(...)`: under `lateAssertionCounts: 'running-test'`
// a call from a callback that lost the test's frame reads the file's state, not the test's.
import type { createExpect } from '@provino/expect'
import { assertionCount, noAssertions } from './vendor/jest-expect/messages.ts'
import type { ExpectedAssertionsErrors } from './vendor/jest-expect/types.ts'

type Expect = ReturnType<typeof createExpect>

const KEY = 'extractExpectedAssertionsErrors'

/**
 * Puts `extractExpectedAssertionsErrors` on `expect`, once: Jest assigns it to the `expect` the
 * globals and `@jest/expect` share. Two places call it: `jestModuleScope` at the worker's boot,
 * before the registry snapshot (a file's restore then keeps it, which `injectGlobals: false` needs,
 * since nothing else builds the globals until a file asks), and `jestGlobals` for a host that never
 * ran `jestModuleScope` (the harness's corpora).
 */
export function installExtractExpectedAssertionsErrors(expect: Expect): void {
  if (Object.hasOwn(expect, KEY)) return
  Object.assign(expect, { [KEY]: (): ExpectedAssertionsErrors => extract(expect) })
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
