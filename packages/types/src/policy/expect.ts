import type { ExpectTable } from '../expect.ts'
import type { Behaviour } from './behaviour.ts'

/**
 * Returns the matcher table a dialect's `expect` exposes (`@provino/expect` loads it once per
 * worker).
 * @public
 */
export type MatcherTableFactory = () => ExpectTable

/**
 * The `expect` slice, read by `@provino/expect`.
 * @public
 */
export interface ExpectPolicy {
  // research: track-01 L221
  /** The namespace in matcher messages and the global matcher slot. Jest: `'jest'`. Vitest: `'vitest'`. */
  readonly matcherNamespace: string
  // T11.16 records Vitest's value.
  /**
   * Where the assertion counters made outside any test go (module scope, `beforeAll`, an
   * `afterAll` after a test's end). `drop`: they count for no test. `next-test`: they go to the
   * next test to end (under concurrency, to the first attempt that asserts or ends with none
   * having asserted: Jest shares one state, and this is the declared improvement), and what is left
   * after the file's last test is dropped.
   * Jest: `next-test` (`fixtures/expect/policies/assertions-outside-test`; jest-circus resets the
   * counters only at `test_done`, `jestAdapterInit.ts` lines 362-367). Vitest: `drop`, not recorded yet.
   * Neutral: `drop`, Provino's own.
   */
  readonly outsideTestCounts: 'drop' | 'next-test'
  /**
   * Where an assertion counts when it lands after its own test has ended (after the test's
   * `onTestFinished` and `onTestFailed` callbacks): an unawaited `.resolves`/`.rejects` that settles
   * later, or an assertion in a timer or callback the test left. `drop`: in its own test, which has
   * already reported, so it counts for no test. `running-test`: in the test running when it lands,
   * its hooks included, if exactly one is, and so does one made outside any test (a timer a
   * `beforeAll`, a describe body or the module scope left); with none running it counts as an
   * assertion made outside a test (`outsideTestCounts` decides); with several (concurrent tests) it
   * stays in its own, so concurrent tests never count each other's. What moves is the call and pass
   * counts, a failure held back (`expect.soft`, a matcher's `dontThrow()`), and `expect.assertions(n)`
   * and `expect.hasAssertions()`; the matcher's context stays its own test's.
   * Jest and Vitest: `running-test` (`fixtures/expect/policies/late-assertions` and
   * `late-assertion-effects`: both keep one state for the global `expect` that every assertion
   * counts into). Neutral: `drop`, Provino's own.
   */
  readonly lateAssertionCounts: 'drop' | 'running-test'
  /**
   * When the checks a test's attempt owes run: `expect.assertions(n)`, `expect.hasAssertions()`,
   * the failures `expect.soft` held back, a required assertion and async assertions nobody awaited.
   * `after-teardowns`: after the attempt's `afterEach` hooks and teardowns, ahead of its
   * `onTestFinished` callbacks. `count-close`: where the attempt's passing count closes, after its
   * callbacks (under paced `boundaryTurns`, `assertionCountRead` turns into `testEnd`), so they
   * see every assertion the count does.
   * Jest: `count-close` (jest-circus checks them in its adapter's `test_done` handler, in the step
   * that reads `numPassingAsserts`: `fixtures/expect/policies/assertion-count-checks`). Vitest:
   * `after-teardowns`, not recorded yet. Neutral: `after-teardowns`, Provino's own.
   */
  readonly endOfTestChecks: 'after-teardowns' | 'count-close'
  /**
   * What counts as an assertion call (`expect.assertions(n)`, `expect.hasAssertions()`).
   * `per-matcher-call`: each matcher call that returns a result (Jest's `makeThrowingMatcher`).
   * `per-expect-call`: each `expect()`, `expect.soft()` and `expect.poll()` call, whatever runs on
   * it: a bare `expect(x)` counts, one `expect(x)` reused for two matchers counts once (Vitest's
   * `createExpect`, `integrations/chai/index.ts` lines 18-20). Jest and neutral: `per-matcher-call`.
   * Vitest: `per-expect-call` (`fixtures/expect/policies/assertions-per-expect`).
   */
  readonly assertionCalls: 'per-matcher-call' | 'per-expect-call'
  // research: track-01 L222
  /** Whether `expect.poll` fails on timeout. Jest: no `expect.poll` (any value; `poll.enabled` is off). Vitest: `true`. */
  readonly pollFailsOnTimeout: boolean
  // research: track-01 L223
  /** Lines of context in diffs. Jest: 5. Vitest: 5. */
  readonly diffContextLines: number
  // research: track-01 L223
  /** How values are printed in messages. Jest: `pretty-format`. Vitest: `pretty-format`. */
  readonly valueFormatter: 'pretty-format'
  // research: track-07 L460
  /**
   * The matcher table, or `null` for `@provino/expect`'s neutral table.
   * Jest: 36 matchers, no aliases. Vitest: 56 Jest-style plus 30 Chai/sinon names.
   */
  readonly matcherTable: Behaviour<MatcherTableFactory> | null
  // research: track-07 L461
  /**
   * The error a failed assertion throws: an `Error` with `matcherResult` and the text in `message`
   * (`matcher-result`), or an `AssertionError` with `diff`/`expected`/`actual` (`assertion-error`).
   * The values name the behaviour, never a runner. Jest: `matcher-result`. Vitest: `assertion-error`.
   */
  readonly errorShape: 'matcher-result' | 'assertion-error'
  /**
   * When `.resolves`/`.rejects` checks its value. `at-call`: when the matcher is called (Jest's
   * `makeRejectMatcher`: `expect(5).resolves.toBe(5)` fails at `.toBe`, a matcher error).
   * `at-read`: when `.resolves`/`.rejects` is read (Vitest's `jest-expect.ts` lines 979-983: a
   * `TypeError` there, `.rejects` of a function calls it then, and a settled failure reports the
   * read's stack). Jest: `at-call`. Vitest: `at-read` (`fixtures/expect/messages/promises`, the
   * non-promise cases' column). Neutral: `at-read`.
   */
  readonly settlementCheck: 'at-call' | 'at-read'
  /**
   * Whether `expect(actual, message)` takes a message after the value, which the table words a
   * failure with. `false`: a second argument is `messages.tooManyArguments`. Jest: `false`.
   * Vitest: `true` (`fixtures/expect/messages/extend-and-misuse`). Neutral: `true`.
   */
  readonly messageArgument: boolean
  /** Equality edge cases. */
  readonly equality: {
    // research: track-07 L463
    /** How `toEqual` compares `Error`s. Jest: `message`. Vitest: `assert`. */
    readonly errors: 'message' | 'assert'
    // research: track-07 L464
    /** Whether two invalid `Date`s are equal. Jest: `unequal`. Vitest: `equal`. */
    readonly invalidDate: 'unequal' | 'equal'
  }
  // research: track-07 L465
  /** Whether `expect.soft` exists. Jest: `false`. Vitest: `true`. */
  readonly soft: boolean
  // research: track-07 L465
  /**
   * `expect.poll`: whether it exists, and its defaults. It stands in for `{ interval, timeout } | false`,
   * as one object so a layer can override a single field.
   * Jest: off. Vitest: on, 50 ms / 1000 ms.
   */
  readonly poll: {
    readonly enabled: boolean
    readonly intervalMs: number
    readonly timeoutMs: number
  }
  // research: track-07 L466
  /** Whether every test must make an assertion. Jest: `false`. Vitest: config `expect.requireAssertions`. */
  readonly requireAssertions: boolean
  // research: track-07 L467
  /** Whether diffs are expanded. Jest: `--expand` (default `false`). Vitest: `expandSnapshotDiff`. */
  readonly expand: boolean
}
