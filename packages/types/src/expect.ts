// Track 7 §Types: the contract between the neutral `expect` engine (`@provino/expect`) and a
// dialect's matcher table, plus the first cut of the matcher registry. The engine owns the front
// end, the per-test state and the global slot; the table owns every matcher, every asymmetric
// matcher, `this.utils` and every word the engine prints. Augmentation, the context supertype
// and the Jest/Vitest bridges are T7.13's (Phase 2).
import type { SnapshotPlugin } from './policy/snapshot.ts'

/**
 * What an equality tester's `this` is: the deep equality it may recurse with.
 * @public
 */
export interface TesterContext {
  /** Deep equality, optionally with custom testers; `strictCheck` also compares types and `undefined` properties. */
  equals(a: unknown, b: unknown, customTesters?: EqualityTester[], strictCheck?: boolean): boolean
}

/**
 * A custom equality tester (`expect.addEqualityTesters`): `undefined` defers to the next tester.
 * The same shape as Jest's `Tester`, so either kind fits where the other is expected.
 * @public
 */
export type EqualityTester = (
  this: TesterContext,
  a: unknown,
  b: unknown,
  customTesters: EqualityTester[],
) => boolean | undefined

/**
 * A matcher's verdict. `message` is a thunk: building it is skipped when the assertion passes.
 * @public
 */
export interface MatcherResult {
  /** Whether the assertion holds (before `.not` is applied). */
  readonly pass: boolean
  /** Builds the failure message; called only when the assertion fails. */
  readonly message: () => string
  /** The received value, shown in the diff when set. */
  readonly actual?: unknown
  /** The expected value, shown in the diff when set. */
  readonly expected?: unknown
}

/**
 * One matcher: `(received, ...expected) → { pass, message }`. Parameters are `never` so a
 * matcher may type them (`(received: number, floor: number) => …`); its `this` is the engine's
 * `MatcherContext`.
 * @public
 */
export type Matcher = (
  received: never,
  ...expected: never[]
) => MatcherResult | Promise<MatcherResult>

/**
 * A set of matchers by name (`expect.extend`'s argument, a plugin's `matchers` contribution).
 * Runs in the worker.
 * @public
 */
export interface MatcherSet {
  readonly [name: string]: Matcher
}

/**
 * Per-test matcher state (plus Jest 30.5's fields). Matchers read it as
 * `this`; `expect.getState()` returns it. Mutable: the engine counts into it.
 * @public
 */
export interface MatcherState {
  /** How many assertions the test has made. */
  assertionCalls: number
  /** The count `expect.assertions(n)` set, or `null`. */
  expectedAssertionsNumber: number | null
  /** The error reported when the assertion count differs from `expectedAssertionsNumber`. */
  expectedAssertionsNumberError?: Error
  /** Whether `expect.hasAssertions()` was called. */
  isExpectingAssertions: boolean
  /** The error reported when `hasAssertions()` was called and no assertion ran. */
  isExpectingAssertionsError?: Error
  /** How many assertions passed. */
  numPassingAsserts: number
  /** Failures held back by `dontThrow()` (snapshot matchers, `expect.soft`) until the test ends. */
  suppressedErrors: Error[]
  /**
   * Async assertions (`.resolves`/`.rejects`, `expect.poll`) the test has not awaited yet. Filled
   * only when the worker turns unawaited-assertion tracking on; an assertion leaves the set when
   * the test calls `.then` on it, and what is left at the test's end is reported.
   */
  pendingAsync: Set<PendingAssertion>
  /** Whether diffs show every line (Jest's `--expand`). */
  expand?: boolean
  /** The test's full name, joined by the core policy's `nameSeparator`. */
  currentTestName?: string
  /** The test's title path: describe titles, then the test title (`TestTask.fullName`). */
  currentTestPath?: readonly string[]
  /** The running test's id; a retry or a repeat has the same one. */
  currentTestId?: string
  /** The test is `test.failing` (`test.fails`): a failed assertion is its expected outcome. */
  testFailing?: boolean
  /** Path of the running test file. */
  testPath?: string
  /** The file's snapshot state (`@provino/snapshot/runtime`), set by the worker. */
  snapshotState?: unknown
  /** Keys a user or a plugin sets through `expect.setState`. */
  [key: string]: unknown
}

/**
 * The asymmetric-matcher protocol both runners share: any object with this shape
 * works inside `toEqual`, `toHaveBeenCalledWith` and the rest.
 * @public
 */
export interface AsymmetricMatcherLike {
  /** `Symbol.for('jest.asymmetricMatcher')`: pretty-format's plugin keys on it. */
  readonly $$typeof: symbol
  /** Whether `other` matches the pattern this object stands for. */
  asymmetricMatch(other: unknown, customTesters?: readonly EqualityTester[]): boolean
  /** A short name for the matcher, used in messages. */
  toString(): string
  /** The text shown when the matcher is printed in a message. */
  toAsymmetricMatcher?(): string
  /** The type the matcher expects, shown in messages. */
  getExpectedType?(): string
}

/**
 * Builds an asymmetric matcher (`expect.any(Number)`, `expect.objectContaining({…})`).
 * @public
 */
export type AsymmetricFactory = (...sample: never[]) => AsymmetricMatcherLike

/**
 * Asymmetric factories by name.
 * @public
 */
export interface AsymmetricFactories {
  readonly [name: string]: AsymmetricFactory
}

/**
 * Where an assertion runs: plainly, or on what a promise resolved or rejected to.
 * @public
 */
export type PromiseVoice = '' | 'resolves' | 'rejects'

/**
 * What the engine knows about the call when it needs a message of its own.
 * @public
 */
export interface MatcherCall {
  /** The name of the matcher called. */
  readonly matcherName: string
  /** Whether the call was negated with `.not`. */
  readonly isNot: boolean
  /** Whether the call ran under `.resolves` or `.rejects`, or neither. */
  readonly promise: PromiseVoice
  /** `expect(actual, message)`'s message, where the table takes one. */
  readonly message?: string
  /**
   * Set for the error of a wrong settlement under `errorShape: 'assertion-error'`: the promise
   * `resolved` under `.rejects`, or `rejected` under `.resolves`. The result's `actual` is the value
   * or the reason.
   */
  readonly settlement?: 'resolved' | 'rejected'
}

/**
 * An async assertion the test has not awaited (yet): what `MatcherState.pendingAsync` holds, and
 * what the dialect words its "was not awaited" error from.
 * @public
 */
export interface PendingAssertion {
  /** `settled` for `.resolves`/`.rejects`; `poll` for `expect.poll(...).matcher()`. */
  readonly kind: 'settled' | 'poll'
  /** The assertion: matcher, `.not`, and `resolves`/`rejects` (`''` for a poll). */
  readonly call: MatcherCall
  /**
   * Made where the user called the matcher, so its stack points at that line. The end-of-test
   * check sets its `message` from the table and reports it.
   */
  readonly error: Error
}

/**
 * The text the engine prints for failures that aren't a matcher's: every word comes from the
 * dialect (non-negotiable 1).
 * @public
 */
export interface ExpectMessages {
  /** `expect(a, b, c)`: more arguments than the dialect's `messageArgument` allows. */
  tooManyArguments(): string
  /** A failed matcher result without a message. */
  noMessage(): string
  /** A matcher returned something other than `{ pass, message? }`. */
  invalidResult(result: unknown): string
  /** `.resolves`/`.rejects` on a value that is not a promise (or a function returning one). */
  notAPromise(call: MatcherCall, received: unknown): string
  /** `.resolves` on a promise that rejected. */
  rejectedInsteadOfResolved(call: MatcherCall, reason: unknown): string
  /** `.rejects` on a promise that resolved. */
  resolvedInsteadOfRejected(call: MatcherCall, value: unknown): string
  /** `expect.extend` given a non-function. */
  invalidMatcher(name: string, value: unknown): string
  /** `expect.addEqualityTesters` given a non-array. */
  invalidTesters(value: unknown): string
  /** Throws when `expect.hasAssertions` gets an argument. */
  ensureNoExpected(expected: unknown, matcherName: string): void
  /** `expect.assertions(expected)` and the test made `actual` assertion calls. */
  assertionCount(expected: number, actual: number): string
  /** `expect.hasAssertions()` and the test made none. */
  noAssertions(): string
  /** `ExpectPolicy.requireAssertions` and the test made none. */
  requiredAssertions(): string
  /** An async assertion the test never awaited, when the policy fails those. */
  unawaited(pending: PendingAssertion): string
  /** An `expect.poll` stage that did not finish inside its timeout: the callback, or the matcher. */
  pollTimeout(stage: 'function' | 'assertion'): string
  /** `expect.poll(...)` read `name`, which polling cannot work with (`resolves`, `toThrow`, ...). */
  pollUnsupported(name: string): string
  /** `expect.soft` or `expect.poll` used where no test is running. */
  outsideTest(name: 'soft' | 'poll'): string
  /**
   * `expect.unreachable(message)`. Only a dialect that has `expect.unreachable` supplies this:
   * its presence is what puts the static on `expect`.
   */
  unreachable?(message: string | undefined): string
}

/**
 * The messages of the engine's own policies, which `@provino/expect`'s `policyMessages` words: a
 * table words them only to override them.
 * @public
 */
export type PolicyMessageKey =
  | 'requiredAssertions'
  | 'unawaited'
  | 'pollTimeout'
  | 'pollUnsupported'
  | 'outsideTest'

/**
 * A table's `messages`: every `ExpectMessages` member, those of the engine's own policies optional.
 * @public
 */
export type ExpectTableMessages = Omit<ExpectMessages, PolicyMessageKey> &
  Partial<Pick<ExpectMessages, PolicyMessageKey>>

/**
 * A dialect's matcher table: what `ExpectPolicy.matcherTable` loads. Its matchers are built-ins
 * (flagged internal, so the engine re-anchors their stack frames like Jest does).
 * @public
 */
export interface ExpectTable {
  /** The matchers `expect(…)` offers. */
  readonly matchers: MatcherSet
  /** Replacements used under `.resolves`/`.rejects` (Jest's `toThrow` reads a rejection). */
  readonly promiseMatchers: MatcherSet
  /** Factories on `expect` (`any`, `objectContaining`, …). */
  readonly asymmetric: AsymmetricFactories
  /** Factories on `expect.not`. */
  readonly asymmetricNot: AsymmetricFactories
  /** `this.utils` inside matchers and asymmetric matchers. */
  readonly utils: object
  /** The table's words; those of the engine's own policies default to `@provino/expect`'s. */
  readonly messages: ExpectTableMessages
  /**
   * The asymmetric form `expect.extend` registers for a custom matcher (`expect.toBeWithin(…)`):
   * called once per registration, it returns the builder `expect.toBeWithin` and
   * `expect.not.toBeWithin` call. Jest makes one class per registration, so instances share a
   * constructor and `toStrictEqual` treats two of them as equal.
   */
  customAsymmetric(name: string, matcher: Matcher): CustomAsymmetricBuilder
  /**
   * The error a failed assertion throws under `ExpectPolicy.errorShape: 'assertion-error'`: called
   * with the failed result (a table's own matchers may carry more on it than `MatcherResult`
   * names), its message and the call. The engine anchors it at the user's call. A table without
   * it can't run under that shape.
   */
  readonly assertionError?: (result: MatcherResult, message: string, call: MatcherCall) => Error
  /**
   * The class name of the error a failed assertion throws under `ExpectPolicy.errorShape:
   * 'matcher-result'` (its `constructor.name`, which `util.inspect` prints). Absent:
   * `MatcherResultError`.
   */
  readonly errorClassName?: string
  /**
   * What `expect(actual)[name]` is for a name that is no matcher and not on `Object.prototype`:
   * the dialect's own chain (Chai's `to`, `be`, `deep`, …, which do their own asserting). Absent:
   * such a name reads `undefined`. `call.matcherName` is the name. Present, a matcher call that
   * passed synchronously returns the assertion it was read from, to chain on (Vitest's
   * `expect(1).toBe(1).to.equal(1)`); absent, `undefined`, as in Jest.
   */
  readonly chain?: (actual: unknown, name: string, call: MatcherCall) => unknown
  /**
   * The deep equality a custom matcher gets as `this.equals` (Vitest's own `equals`, which reads an
   * error's name, cause and own properties). Absent: Jest's.
   */
  readonly equals?: TesterContext['equals']
}

/**
 * Builds one instance of a custom matcher's asymmetric form: `inverse` for `expect.not`.
 * @public
 */
export type CustomAsymmetricBuilder = (
  inverse: boolean,
  sample: readonly unknown[],
) => AsymmetricMatcherLike

// T7.13 makes it augmentable and types `T`.
/**
 * The built-in matchers, by the return type `R` (`void`, or `Promise<void>` under
 * `.resolves`/`.rejects`). A dialect registers a subset at runtime; an unregistered name reads
 * `undefined`. It is not augmentable yet, and `T` is not typed.
 * @public
 */
export interface Matchers<R extends void | Promise<void> = void> {
  /** Passes when the received value is `expected` by `Object.is`. */
  toBe(expected: unknown): R
  /** Passes when the received number is within `numDigits` decimal digits of `expected`. */
  toBeCloseTo(expected: number, numDigits?: number): R
  /** Passes when the received value is not `undefined`. */
  toBeDefined(): R
  /** Passes when the received value is falsy. */
  toBeFalsy(): R
  /** Passes when the received number is greater than `expected`. */
  toBeGreaterThan(expected: number | bigint): R
  /** Passes when the received number is at least `expected`. */
  toBeGreaterThanOrEqual(expected: number | bigint): R
  /** Passes when the received value is an instance of the class `expected`. */
  toBeInstanceOf(expected: unknown): R
  /** Passes when the received number is less than `expected`. */
  toBeLessThan(expected: number | bigint): R
  /** Passes when the received number is at most `expected`. */
  toBeLessThanOrEqual(expected: number | bigint): R
  /** Passes when the received value is `NaN`. */
  toBeNaN(): R
  /** Passes when the received value is `null`. */
  toBeNull(): R
  /** Passes when the received value is truthy. */
  toBeTruthy(): R
  /** Native mode's own matcher: `typeof received` is `expected`. */
  toBeTypeOf(
    expected:
      | 'bigint'
      | 'boolean'
      | 'function'
      | 'number'
      | 'object'
      | 'string'
      | 'symbol'
      | 'undefined',
  ): R
  /** Passes when the received value is `undefined`. */
  toBeUndefined(): R
  /** Passes when the received array, string or iterable contains `expected` (compared with `===` for items). */
  toContain(expected: unknown): R
  /** Passes when the received array has an item that equals `expected` recursively. */
  toContainEqual(expected: unknown): R
  /** Passes when the received value equals `expected` recursively; properties that are `undefined` are ignored. */
  toEqual(expected: unknown): R
  /** Passes when the received value has a `length` of `expected`. */
  toHaveLength(expected: number): R
  /** Passes when the received object has the property at `path`, and equals `value` when one is given. */
  toHaveProperty(path: string | readonly (string | number)[], value?: unknown): R
  /** Passes when the received string contains `expected` or matches it as a regular expression. */
  toMatch(expected: string | RegExp): R
  /** Passes when the received object has the properties of `expected`, recursively; extra properties are allowed. */
  toMatchObject(expected: object | readonly object[]): R
  /** Native mode's own matcher: the predicate accepts `received`. */
  toSatisfy(predicate: (received: never) => unknown): R
  /** Like `toEqual`, and also compares types, `undefined` properties and sparse arrays. */
  toStrictEqual(expected: unknown): R
  /** Passes when the received function throws; `expected` narrows it to an error, a message or a pattern. */
  toThrow(expected?: unknown): R
  /** Passes when the mock was called at least once. */
  toHaveBeenCalled(): R
  /** Passes when the mock was called exactly `expected` times. */
  toHaveBeenCalledTimes(expected: number): R
  /** Passes when the mock was called at least once with these arguments. */
  toHaveBeenCalledWith(...expected: readonly unknown[]): R
  /** Passes when the mock's latest call had these arguments. */
  toHaveBeenLastCalledWith(...expected: readonly unknown[]): R
  /** Passes when the mock's `nth` call (counting from 1) had these arguments. */
  toHaveBeenNthCalledWith(nth: number, ...expected: readonly unknown[]): R
  /** Passes when the mock returned at least once without throwing. */
  toHaveReturned(): R
  /** Passes when the mock returned exactly `expected` times. */
  toHaveReturnedTimes(expected: number): R
  /** Passes when the mock returned `expected` at least once. */
  toHaveReturnedWith(expected: unknown): R
  /** Passes when the mock's latest call returned `expected`. */
  toHaveLastReturnedWith(expected: unknown): R
  /** Passes when the mock's `nth` call (counting from 1) returned `expected`. */
  toHaveNthReturnedWith(nth: number, expected: unknown): R
  /** Compares with the snapshot stored in the file's `.snap`. */
  toMatchSnapshot(propertiesOrHint?: object | string, hint?: string): R
  // T7.10; the writer is T7.11.
  /** Compares with the snapshot written in the test's source. */
  toMatchInlineSnapshot(propertiesOrSnapshot?: object | string, snapshot?: string): R
  /** Passes when the error the received function throws has the message stored in the file's snapshot. */
  toThrowErrorMatchingSnapshot(hint?: string): R
  /** Passes when the error the received function throws has the message written in the test's source. */
  toThrowErrorMatchingInlineSnapshot(snapshot?: string): R
}

/**
 * What `expect(actual)` returns.
 * @public
 */
export type Assertion<R extends void | Promise<void> = void> = Matchers<R> & {
  readonly not: Matchers<R>
  readonly resolves: Matchers<Promise<void>> & { readonly not: Matchers<Promise<void>> }
  readonly rejects: Matchers<Promise<void>> & { readonly not: Matchers<Promise<void>> }
}

/**
 * What `expect.poll` passes to the function it polls.
 * @public
 */
export interface PollContext {
  /** Aborted when the poll's timeout passes, so a slow callback can stop. */
  readonly signal: AbortSignal
}

/**
 * `expect.poll`'s options. Each falls back to `ExpectPolicy.poll`.
 * @public
 */
export interface PollOptions {
  /** Milliseconds between two calls of the polled function. */
  readonly interval?: number
  /** Milliseconds after which the poll gives up. */
  readonly timeout?: number
}

/**
 * What `expect.poll(fn)` returns: matchers that retry until they pass and return a promise to
 * await. No `resolves`/`rejects`, and no matcher that throws or snapshots.
 * @public
 */
export type PollAssertion = Matchers<Promise<void>> & {
  readonly not: Matchers<Promise<void>>
}

/**
 * The asymmetric factories both runners have, inverted on `expect.not`.
 * @public
 */
export interface InvertibleAsymmetric {
  /** Matches an array that contains every item of `sample`. */
  arrayContaining(sample: readonly unknown[]): AsymmetricMatcherLike
  /** Matches a number within `numDigits` decimal digits of `expected`. */
  closeTo(expected: number, numDigits?: number): AsymmetricMatcherLike
  /** Matches an object that has every property of `sample`. */
  objectContaining(sample: object): AsymmetricMatcherLike
  /** Matches a string that contains `expected`. */
  stringContaining(expected: string): AsymmetricMatcherLike
  /** Matches a string that matches `expected`, a string or a regular expression. */
  stringMatching(expected: string | RegExp): AsymmetricMatcherLike
}

/**
 * The `expect` function and its statics. Every factory in the table is on it by name; the
 * shared ones are typed here, and a dialect-only one (Jest's `arrayOf`) reads as `unknown`.
 * @public
 */
export interface ExpectStatic extends InvertibleAsymmetric {
  /** Starts an assertion on `actual`; `message` is shown when it fails, where the dialect's table takes one. */
  (actual: unknown, message?: string): Assertion
  /** The asymmetric factories, inverted. */
  readonly not: InvertibleAsymmetric & { readonly [asymmetric: string]: unknown }
  /** Matches any value of the given constructor's type. */
  any(type: unknown): AsymmetricMatcherLike
  /** Matches anything but `null` and `undefined`. */
  anything(): AsymmetricMatcherLike
  /** Registers custom matchers. */
  extend(matchers: MatcherSet): void
  /** Adds custom testers that `toEqual` and the other equality matchers try first. */
  addEqualityTesters(testers: readonly EqualityTester[]): void
  /** Fails the test unless exactly `expected` assertions run. */
  assertions(expected: number): void
  /** Fails the test unless at least one assertion runs. */
  hasAssertions(): void
  /** Present when `ExpectPolicy.soft` is on: a failure is recorded and the test goes on. */
  soft?: (actual: unknown, message?: string) => Assertion
  /** Present when `ExpectPolicy.poll.enabled` is on. */
  poll?: (fn: (context: PollContext) => unknown, options?: PollOptions) => PollAssertion
  /** Present when the dialect's table words it (`ExpectMessages.unreachable`). */
  unreachable?: (message?: string) => never
  /** Returns the matcher state of the running test. */
  getState(): MatcherState
  /** Merges `state` into the matcher state of the running test. */
  setState(state: Partial<MatcherState>): void
  /** Adds a snapshot serializer for the running file, ahead of the others. */
  addSnapshotSerializer(plugin: SnapshotPlugin): void
  /** Any other factory the dialect's table registers, by name. */
  readonly [asymmetric: string]: unknown
}
