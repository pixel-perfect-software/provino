// The Jest dialect's `expect` slice (T7.5). Every value is checked against Jest 30.5.2 by T1.7
// (`policy-truth/claims/snapshot.ts` in the harness, which holds the expect claims too).
import { moduleRef } from '@provino/policy'
import type { ExpectPolicy, MatcherTableFactory } from '@provino/types'

/** This package's worker entry, resolved once (`RESOLVE_CALL` reads the literal call). */
const RUNTIME = import.meta.resolve('@provino/dialect-jest/internal/runtime')

/**
 * Jest 30.5's `expect` policy.
 * @public
 */
export const jestExpectPolicy: ExpectPolicy = {
  // research: track-01 L221
  matcherNamespace: 'jest',
  // research: track-01 L222 (Jest has no `expect.poll`; any value, with `poll.enabled` off)
  pollFailsOnTimeout: true,
  // research: track-01 L223
  diffContextLines: 5,
  // research: track-01 L223
  valueFormatter: 'pretty-format',
  // research: track-07 L460 (36 matchers, no aliases; B08 has the 32 that aren't snapshots)
  // Resolved here, so the worker's loader finds it from any package (a bare specifier would
  // resolve from @provino/policy).
  matcherTable: moduleRef<MatcherTableFactory>(RUNTIME, 'jestExpectTable'),
  // claim: expect.outsideTestCounts (fixtures/expect/policies/assertions-outside-test)
  outsideTestCounts: 'next-test',
  // claim: expect.lateAssertionCounts (fixtures/expect/policies/late-assertions)
  lateAssertionCounts: 'running-test',
  // claim: expect.endOfTestChecks (fixtures/expect/policies/assertion-count-checks)
  endOfTestChecks: 'count-close',
  // claim: expect.assertionCalls (fixtures/expect/policies/assertions-per-expect)
  assertionCalls: 'per-matcher-call',
  // research: track-07 L461
  errorShape: 'matcher-result',
  // claim: expect.settlementCheck (fixtures/expect/messages/promises)
  settlementCheck: 'at-call',
  // claim: expect.messageArgument (fixtures/expect/messages/extend-and-misuse)
  messageArgument: false,
  // research: track-07 L463, L464
  equality: { errors: 'message', invalidDate: 'unequal' },
  // research: track-07 L465
  soft: false,
  // research: track-07 L465 (off; the interval and timeout are unused)
  poll: { enabled: false, intervalMs: 50, timeoutMs: 1000 },
  // research: track-07 L466
  requireAssertions: false,
  // research: track-07 L467 (`--expand` defaults to false)
  expand: false,
}
