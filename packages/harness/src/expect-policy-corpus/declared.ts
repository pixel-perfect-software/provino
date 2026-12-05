// The policy corpus's declared divergences (T7.8). Every entry pins what Provino gives; see
// `compare.ts` for how an entry is held to it: an undeclared difference fails, so does an entry
// the run no longer needs, and so does one whose pinned observation is not what the run gives.
import type { Declared } from './compare.ts'

const CONCURRENT = 'assertions-concurrent.test.ts::global expect under test.concurrent'

/** P4/P5: the improvement the build plan names (Track 7 F5, T7.8, risk table). */
/** D249, DV242: the aliases Jest 30 removed, which Jest 30.5 calls with V8's TypeError. */
const ALIASES = [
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
] as const
const JEST_29_ALIAS =
  "the alias is registered as Jest 29.7 had it, Provino's leniency for a project written for " +
  'Jest 29 (D249, DV242): each assertion would pass, so the test passes where Jest 30.5 fails it ' +
  'with "is not a function"'

const PER_TEST_COUNT =
  'a count per test under test.concurrent: Jest shares one counter across the five tests, so ' +
  'the two that miss their count pass there (P4/P5, our documented improvement)'

/**
 * Differences from the Jest goldens, keyed `fixture (jest) test`.
 */
export const JEST_DECLARED: Readonly<Record<string, Declared>> = {
  ...Object.fromEntries(
    ALIASES.map((alias) => [
      `removed-aliases (jest) removed-aliases.test.ts::aliases removed in Jest 30 › ${alias}#0`,
      { reason: JEST_29_ALIAS, ours: { status: 'passed', errors: [], passingAssertions: 1 } },
    ]),
  ),
  [`assertions-concurrent (jest) ${CONCURRENT} › assertions(1) missed after 80 ms#0`]: {
    reason: PER_TEST_COUNT,
    ours: {
      status: 'failed',
      errors: [
        {
          name: 'Error',
          message:
            'Error: expect.assertions(1)\n\nExpected one assertion to be called but received zero assertion calls.',
          userFrame: '<root>/assertions-concurrent.test.ts:25:12',
        },
      ],
      passingAssertions: 0,
    },
  },
  [`assertions-concurrent (jest) ${CONCURRENT} › hasAssertions missed after 100 ms#0`]: {
    reason: PER_TEST_COUNT,
    ours: {
      status: 'failed',
      errors: [
        {
          name: 'Error',
          message:
            'Error: expect.hasAssertions()\n\nExpected at least one assertion to be called but received none.',
          userFrame: '<root>/assertions-concurrent.test.ts:30:12',
        },
      ],
      passingAssertions: 0,
    },
  },
}

const COUNT = 'assertions-count.test.ts::expect.assertions'
const SOFT = 'soft-and-poll.vitest.test.ts::expect.soft'

/** Vitest makes the count error in its runner, after the test: no frame of the test's. */
const COUNT_FRAME =
  "the count error points at the `expect.assertions` call; Vitest's is made by its runner after " +
  'the test, so it has no frame of the test (an improvement)'

/** Provino's count error, at the `expect.assertions` call (`file`, `line`, `column`). */
const countError = (
  expected: number,
  actual: number,
  line: number,
  file = 'assertions-count.test.ts',
  column = 12,
) => ({
  name: 'Error',
  message: `Error: expected number of assertions to be ${expected}, but got ${actual}`,
  userFrame: `<root>/${file}:${line}:${column}`,
})

const LATE = 'late-assertions.test.ts'
const EFFECTS = 'late-assertion-effects.test.ts'

const toBeError = (received: number, expected: number, at: string) => ({
  name: 'AssertionError',
  message: `AssertionError: expected ${received} to be ${expected} // Object.is equality`,
  userFrame: `<root>/${at}`,
})

/**
 * Differences from the Vitest goldens, keyed `fixture (vitest) test`, compared in text (status and
 * every error, no passing count: Vitest's JSON has none). The eleven aliases Jest 30 removed
 * (`removed-aliases`) are in the Vitest dialect's own table (T7.6), as Vitest keeps them, so they
 * no longer differ.
 */
export const VITEST_DECLARED: Readonly<Record<string, Declared>> = {
  [`assertions-count (vitest) ${COUNT} › assertions(2) missed with one made#0`]: {
    reason: COUNT_FRAME,
    ours: { status: 'failed', errors: [countError(2, 1, 11)] },
  },
  [`assertions-count (vitest) ${COUNT} › assertions(1) exceeded with two made#0`]: {
    reason: COUNT_FRAME,
    ours: { status: 'failed', errors: [countError(1, 2, 16)] },
  },
  'assertions-per-expect (vitest) assertions-per-expect.test.ts::assertions per expect › one expect reused for two matchers, with assertions(2)#0':
    {
      reason: COUNT_FRAME,
      ours: {
        status: 'failed',
        errors: [
          {
            name: 'Error',
            message: 'Error: expected number of assertions to be 2, but got 1',
            userFrame: '<root>/assertions-per-expect.test.ts:19:12',
          },
        ],
      },
    },
  [`late-assertions (vitest) ${LATE}::expect.assertions in the next test › assertions(1) after a timer asserted#0`]:
    { reason: COUNT_FRAME, ours: { status: 'failed', errors: [countError(1, 2, 49, LATE)] } },
  [`late-assertions (vitest) ${LATE}::landing in a beforeEach › the next test › assertions(1) after its beforeEach#0`]:
    { reason: COUNT_FRAME, ours: { status: 'failed', errors: [countError(1, 2, 90, LATE, 14)] } },
  [`late-assertion-effects (vitest) ${EFFECTS}::a late expect.assertions › asserts once, then waits#0`]:
    {
      reason: COUNT_FRAME,
      ours: { status: 'failed', errors: [countError(3, 1, 18, EFFECTS, 14)] },
    },
  [`late-assertion-effects (vitest) ${EFFECTS}::a timer a beforeAll left › assertions(1), then waits#0`]:
    { reason: COUNT_FRAME, ours: { status: 'failed', errors: [countError(1, 2, 48, EFFECTS)] } },
  [`late-assertion-effects (vitest) ${EFFECTS}::a timer a describe body left › assertions(1), releases the timer, then waits#0`]:
    { reason: COUNT_FRAME, ours: { status: 'failed', errors: [countError(1, 2, 71, EFFECTS)] } },
  [`late-assertion-effects (vitest) ${EFFECTS}::a timer the module scope left › assertions(1), releases the timer, then waits#0`]:
    { reason: COUNT_FRAME, ours: { status: 'failed', errors: [countError(1, 2, 85, EFFECTS)] } },
  [`assertions-count (vitest) ${COUNT} › assertions(2) missed after a failed assertion#0`]: {
    reason:
      'Vitest checks the counts only on a test whose body passed; Provino adds the count error to ' +
      "a failed test too (`@provino/expect`'s end-of-test check, a known limit: no policy key says " +
      'which; the test fails either way)',
    ours: {
      status: 'failed',
      errors: [toBeError(1, 2, 'assertions-count.test.ts:35:15'), countError(2, 1, 34)],
    },
  },
  [`soft-and-poll (vitest) ${SOFT} › a soft failure then a failing hard assertion stops the test#0`]:
    {
      reason:
        'the errors come in another order: Vitest pushes a soft failure onto the result as it ' +
        "happens, ahead of the error the body throws; Provino's end-of-test check adds the held " +
        'failures after it (a known limit of the order core collects errors in)',
      ours: {
        status: 'failed',
        errors: [
          toBeError(2, 3, 'soft-and-poll.vitest.test.ts:14:15'),
          toBeError(1, 2, 'soft-and-poll.vitest.test.ts:13:20'),
        ],
      },
    },
}
