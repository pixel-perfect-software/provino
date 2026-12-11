// The Jest dialect's matcher table (T7.5): what `jestExpectPolicy.matcherTable` loads. The
// matchers, asymmetric matchers and messages are Jest 30.5.2's own, vendored in
// `vendor/jest-expect/` (see its UPSTREAM.md). Jest 30 removed the aliases (`toBeCalled`,
// `toThrowError`, …, #14632); they are registered after the rest as Jest 29.7 had them
// (`jest29-aliases.ts`), Provino's leniency for a project written for Jest 29 (D249, DV242), where
// Jest 30.5 throws V8's `expect(...).toBeCalled is not a function`. The four snapshot matchers are
// `@provino/expect`'s (T7.10): they run over the file's snapshot state, whose printer and words are
// this dialect's (`snapshot-printer.ts`).
import { iterableEquality, subsetEquality } from '@jest/expect-utils'
import { snapshotMatchers } from '@provino/expect'
import type { ExpectTable } from '@provino/types'
import { jest29AliasMatchers, jest29AliasPromiseMatchers } from './jest29-aliases.ts'
import { withTestIdentity } from './snapshot-state-view.ts'
import {
  any,
  anything,
  arrayContaining,
  arrayNotContaining,
  arrayOf,
  closeTo,
  notArrayOf,
  notCloseTo,
  objectContaining,
  objectNotContaining,
  stringContaining,
  stringMatching,
  stringNotContaining,
  stringNotMatching,
} from './vendor/jest-expect/asymmetricMatchers.ts'
import { createCustomMatcher } from './vendor/jest-expect/customMatcher.ts'
import { lazyUtils } from './vendor/jest-expect/lazy-jest-packages.ts'
import matchers from './vendor/jest-expect/matchers.ts'
import * as messages from './vendor/jest-expect/messages.ts'
import spyMatchers from './vendor/jest-expect/spyMatchers.ts'
import toThrowMatchers, {
  createMatcher as createThrowMatcher,
} from './vendor/jest-expect/toThrowMatchers.ts'
import type { RawMatcherFn } from './vendor/jest-expect/types.ts'

/**
 * Builds the Jest 30.5 matcher table. The worker loads it once, by `ModuleRef`, after the slot is
 * installed.
 * @public
 */
export function jestExpectTable(): ExpectTable {
  // `toMatchFileSnapshot` is Vitest's; Jest has no such matcher.
  const snapshot = snapshotMatchers({ fileSnapshot: false })
  return {
    // expect 30.5.2's `class JestAssertionError extends Error` (`build/index.js` L2085): a caught failure's
    // `constructor.name` (`realm/expect-values`).
    errorClassName: 'JestAssertionError',
    // The order Jest registers them in (`expect/src/index.ts` L459–L461), then jest-circus's
    // `expect.extend` of the snapshot matchers, then Jest 29's aliases.
    matchers: {
      ...matchers,
      ...spyMatchers,
      ...toThrowMatchers,
      ...withTestIdentity(snapshot.matchers),
      ...jest29AliasMatchers(),
    },
    // `getPromiseMatcher` (index.ts L92–L103): under `.resolves`/`.rejects`, `toThrow` reads the
    // settled value as the thrown one, and the two snapshot matchers that read a thrown error are
    // told the value is the error. They are fresh functions, so they aren't flagged internal.
    // Jest 29.7's `getPromiseMatcher` gave `toThrowError` the same form.
    promiseMatchers: {
      toThrow: createThrowMatcher('toThrow', true),
      ...withTestIdentity(snapshot.promiseMatchers),
      ...jest29AliasPromiseMatchers(),
    },
    asymmetric: {
      any,
      anything,
      arrayContaining,
      arrayOf,
      closeTo,
      objectContaining,
      stringContaining,
      stringMatching,
    },
    // `expect.not` (index.ts L406–L413).
    asymmetricNot: {
      arrayContaining: arrayNotContaining,
      arrayOf: notArrayOf,
      closeTo: notCloseTo,
      objectContaining: objectNotContaining,
      stringContaining: stringNotContaining,
      stringMatching: stringNotMatching,
    },
    // What `makeThrowingMatcher` gives matchers as `this.utils` (index.ts L284–L288).
    utils: lazyUtils({ iterableEquality, subsetEquality }, false),
    // Jest's text; the engine words the policies Jest lacks (`@provino/expect`'s `policyMessages`,
    // as Vitest prints them). No `unreachable`: Jest has no `expect.unreachable`, and its absence
    // here keeps it off `expect`.
    messages,
    customAsymmetric: (name, matcher) =>
      createCustomMatcher(name, matcher as unknown as RawMatcherFn),
  }
}
