// @provino/expect: the neutral expect engine (Track 7 R1). The dialect supplies the matchers,
// the asymmetric matchers, `this.utils` and every message through an `ExpectTable`.
export { AsymmetricMatcher } from './asymmetric.ts'
export { matcherCallStack } from './call-stack.ts'
export type { MatcherContext } from './context.ts'
export {
  createEndOfTest,
  type EndOfTest,
  type EndOfTestAttempt,
  type EndOfTestOptions,
} from './end-of-test.ts'
export { equalityTesters } from './equality.ts'
export { ExpectError, type ExpectErrorCode } from './errors.ts'
export {
  type CreateExpectOptions,
  createExpect,
  MatcherResultError,
  type UnawaitedAssertion,
} from './expect.ts'
export { policyMessages } from './policy-messages.ts'
export type { PollTimers } from './poll.ts'
export {
  createMatcherRegistry,
  installMatchersSlot,
  MATCHERS_SLOT,
  type MatcherRegistry,
  type MatchersSlot,
  type RegistrySnapshot,
  type SlotHandle,
  snapshotRegistry,
} from './slot.ts'
export { type SnapshotMatchersOptions, snapshotMatchers } from './snapshot-matchers.ts'
export {
  type AttemptRun,
  createStateSource,
  type ExpectRealm,
  type StateSource,
  type StateSourceOptions,
  type TestRun,
} from './state.ts'
// Jest's equality (vendored, B27c): the testers the neutral matcher table composes.
export {
  arrayBufferEquality,
  equals,
  getObjectKeys,
  getObjectSubset,
  getPath,
  isA,
  isError,
  iterableEquality,
  pathAsArray,
  sparseArrayEquality,
  subsetEquality,
  typeEquality,
} from './vendor/expect-utils/index.ts'
