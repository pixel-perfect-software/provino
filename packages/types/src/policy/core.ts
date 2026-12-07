import type { Behaviour } from './behaviour.ts'

/**
 * The four hook kinds.
 * @public
 */
export type HookKind = 'beforeAll' | 'beforeEach' | 'afterEach' | 'afterAll'

/**
 * How hooks of one kind run: in declaration order, reversed (a stack), or all at once.
 * @public
 */
export type HookOrder = 'declaration' | 'reverse' | 'parallel'

/**
 * What kind of table a `.each` row came from, which both runners read the whole table to know:
 * `rows` (every row an array, or every row an object), `template` (a tagged template, whose rows
 * are objects keyed by its headings) or `mixed` (anything else: each row is then one value,
 * handed over as `[item]`).
 * @public
 */
export type EachTableKind = 'rows' | 'template' | 'mixed'

/**
 * Formats a `test.each`/`describe.each` title from its template and row. `kind` says what table
 * the row came from; without it the row is read as one of an array table.
 * @public
 */
export type FormatEachTitle = (
  template: string,
  row: readonly unknown[] | Readonly<Record<string, unknown>>,
  index: number,
  kind?: EachTableKind,
) => string

/**
 * Prints a value inside a message the runtime builds: a `done(reason)` failure, a test function's
 * non-promise return.
 * @public
 */
export type FormatValue = (value: unknown) => string

/**
 * Replaces the error of a failed test with the value to report in its place, or returns it as it
 * is. Called once per error attached to a test, when it is attached to the test's result, with the
 * thrown value itself and the run's `expand` (what its diffs print in full).
 * @public
 */
export type ShapeTestError = (error: unknown, options: { readonly expand: boolean }) => unknown

/**
 * The escape hatch for an ordering no `HookOrder` describes: returns the hooks of one kind in
 * the order to run them.
 * @public
 */
export type OrderHooks = <Hook>(hooks: readonly Hook[], kind: HookKind) => readonly Hook[]

/**
 * Builds the shuffle of one file from the run's seed: the returned function reorders an array in
 * place (and returns it), drawing from one generator that the file's suites share, in the order
 * they first run. Used when the run is randomized (Jest's `--randomize`).
 * @public
 */
export type ShuffleFactory = (seed: number) => <T extends ShuffleItem>(items: T[]) => T[]

/**
 * What a shuffle may read of the items it reorders: a suite's children, each a file's or a
 * suite's node or a test, and whether it runs concurrently (`undefined` when the code did not say).
 * @public
 */
export interface ShuffleItem {
  /** Whether the item is a file, a suite or a test. */
  readonly type: 'file' | 'suite' | 'test'
  /** Whether the item runs concurrently; `undefined` when the code did not say. */
  readonly concurrent?: boolean | undefined
}

/**
 * Words the timeout of a test or a hook (`CorePolicy.timeouts.message`). Called when the deadline
 * passes, with what timed out, the timeout in milliseconds as the user gave it and whether the
 * function takes a `done` callback (`firstArg: 'done-if-arity'`, whose timeout is the callback
 * never being called). Returns the failure's message.
 * @public
 */
export type FormatTimeout = (timeout: {
  readonly subject: 'test' | 'hook'
  readonly ms: number
  readonly done: boolean
}) => string

/**
 * Which of core's definition checks an error comes from (`CorePolicy.definitions.messages`):
 * `parse`, a fixture function whose dependencies can't be read from its first parameter; `dependency`,
 * a definition that can't be built from the ones it reads (a cycle, a narrower scope, an unknown
 * scope); `access`, a value read where its scope has no value. Vitest 5.0.5 names the three
 * `FixtureParseError`, `FixtureDependencyError` and `FixtureAccessError`
 * (`packages/vitest/src/runtime/runner/errors.ts`).
 * @public
 */
export type DefinitionErrorKind = 'parse' | 'dependency' | 'access'

/**
 * One definition error as core finds it, before it is worded.
 * @public
 */
export interface DefinitionErrorInfo {
  /** The kind of error: `parse`, `dependency` or `access`. */
  readonly kind: DefinitionErrorKind
  /** Which check failed: a stable code core names it by. */
  readonly code: string
  /** The definition the error is about. */
  readonly key: string
  /** Core's own words for it, which a behaviour may keep. */
  readonly message: string
  /** The values the words are built from (another key, a scope), by name. */
  readonly params: Readonly<Record<string, string>>
}

/**
 * Words a definition error (`CorePolicy.definitions.messages`): the name and message of the
 * `Error` core throws for it.
 * @public
 */
export type FormatDefinitionError = (error: DefinitionErrorInfo) => {
  readonly name: string
  readonly message: string
}

/**
 * Which of core's argument checks an error comes from (`CorePolicy.collect.messages`):
 * `missing-fn`, a test or describe with no function (`missingTestFn: 'throw'`); `invalid-fn`, a
 * function argument that isn't one (a test's, a describe's or a hook's); `invalid-name`, a name that
 * isn't one (`collect.names: 'descriptor'`); `todo-arguments`, a todo given more than a
 * description (`collect.todoWithFn: 'throw'`).
 * @public
 */
export type CollectErrorKind = 'missing-fn' | 'invalid-fn' | 'invalid-name' | 'todo-arguments'

/**
 * One argument error as core finds it, before it is worded.
 * @public
 */
export interface CollectErrorInfo {
  /** Which check failed. */
  readonly kind: CollectErrorKind
  /** What was called: a test, a describe or a hook. */
  readonly subject: 'test' | 'describe' | 'hook'
  /** The argument the check refused: the name, or the function argument. */
  readonly received: unknown
  /** Core's own words for it, which a behaviour may keep. */
  readonly message: string
}

/**
 * Words an argument error of `test`, `describe` or a hook (`CorePolicy.collect.messages`): the
 * message of the `Error` core throws for it.
 * @public
 */
export type FormatCollectError = (error: CollectErrorInfo) => string

// B14 records the ground truth.
/**
 * The `core` slice, read by `@provino/core`: collection, hooks, timeouts, naming,
 * retries and focus.
 *
 * Each key's comment gives the Jest 30.5 and Vitest 5.0 values from the research. None is
 * checked against the real runners yet; ground truth is recorded for every one later.
 * @public
 */
export interface CorePolicy {
  // research: track-01 L180, track-05 L313
  /**
   * Order of each hook kind.
   * Jest: all `declaration`. Vitest: before `declaration`, after `reverse` (`sequence.hooks: 'stack'`).
   */
  readonly hookOrder: { readonly [K in HookKind]: HookOrder }
  // research: track-01 L181, track-05 L315, track-12 L528
  /**
   * Whether `beforeEach`/`afterEach` run around `test.concurrent` tests. Jest: `false`. Vitest: `true`.
   */
  readonly eachHooksForConcurrent: boolean
  // research: track-01 L182, track-05 L316
  /**
   * What a test function's first parameter is: a `done` callback when the function declares one,
   * or a test context.
   * Jest: `done-if-arity`. Vitest: `context`.
   */
  readonly firstArg: 'done-if-arity' | 'context'
  // research: track-01 L183
  /** Whether generator functions are accepted as tests. Jest: `true`. Vitest: `false`. */
  readonly allowGeneratorFns: boolean
  // research: track-01 L184, track-05 L315, track-05 L318, track-11 L514 B14 picks the teardown timeout.
  /**
   * Default timeouts in ms, and whether a synchronous overrun of the test timeout fails the test.
   * Jest: test 5000, hook 5000, catchSyncOverrun `false`; Jest has no teardown timeout, so the value is
   * picked to reproduce its behaviour.
   * Vitest: 5000 / 10000 / 10000, catchSyncOverrun `true`.
   */
  readonly timeouts: {
    readonly test: number
    readonly hook: number
    readonly teardown: number
    readonly catchSyncOverrun: boolean
    // Added in B07's review; recorded in B14a.
    /**
     * What a timeout of `0` given to a test or hook means: the default timeout (Jest:
     * `test.timeout || testTimeout`) or no deadline (Vitest).
     */
    readonly zero: 'default' | 'none'
    /**
     * Whether a timeout given for one test or hook applies: a test's third argument, a hook's
     * second, a timeout in a test's or a suite's options, and a default set from inside a file
     * (`Runtime.setDefaultTimeout`, Jest's `jest.setTimeout`). `apply` (Jest, Vitest and neutral):
     * it bounds that call. `ignore`: only the defaults above apply. Provino's own key, `apply`
     * everywhere; a Jest config naming jest-light-runner gets `ignore` from the Jest config reader,
     * as that runner sets no deadline on any call.
     */
    readonly perCall: 'apply' | 'ignore'
    /**
     * How the timeout of a test or hook is worded. `null`: core's own, a `CoreError` with the code
     * `CORE_TIMEOUT` and the text `Test timed out in 5000ms.` (a teardown's and a listener's always
     * are). Otherwise the behaviour's message, on a plain `Error` (still with the code) whose stack
     * is that message and the place the test or hook was registered: jest-circus rejects with a
     * string, and its `_getError` turns that into the call's `asyncError`, registered there, with
     * the message `thrown: "<text>"`. Jest: a ref to `formatTimeout` (jest-circus 30.5.2's
     * `_makeTimeoutMessage`). Vitest and neutral: `null` (Vitest's text is core's). Provino's own
     * key; the value is backed by `runtime/timeouts`, `runtime/done-callback` and
     * `runtime/done-hooks`.
     */
    readonly message: Behaviour<FormatTimeout> | null
  }
  // research: track-01 L185, track-05 L321
  /**
   * Joins describe and test names into the full name used for filtering, `currentTestName` and
   * reports. Jest: `' '`. Vitest: `' > '`.
   */
  readonly nameSeparator: string
  // research: track-01 L186
  /** RegExp flags for `-t`/`testNamePattern`. Jest: `'i'`. Vitest: `''`. */
  readonly testNamePatternFlags: string
  // research: track-01 L187, track-05 L312
  /**
   * A test declared without a function.
   * Jest: `throw`. Vitest: `todo`.
   */
  readonly missingTestFn: 'throw' | 'todo'
  // research: track-01 L188, track-05 L311
  /**
   * An `async` describe callback.
   * Jest: `throw`. Vitest: `await`.
   */
  readonly asyncDescribe: 'throw' | 'await'
  // research: track-01 L189
  /** A test function that returns a non-promise value. Jest: `fail`. Vitest: `ignore`. */
  readonly nonPromiseReturn: 'fail' | 'ignore'
  // B31 (I85, D271): jest-circus 30.5.2 `callAsyncCircusFn`; runtime corpus `promise-executor-frame`.
  /**
   * How a test or hook function is called. `direct`: from the runner's own frame.
   * `promise-executor`: synchronously inside a `new Promise` executor, so a stack the function's
   * synchronous part captures has a `new Promise (<anonymous>)` frame below it, and a generator
   * test's first step has a second one, as a generator driver that makes its own promise gives.
   * Settling is unchanged: the call takes no extra microtask turn. A describe body is always called
   * directly. Jest: `promise-executor`. Vitest: `direct`.
   */
  readonly callFrame: 'direct' | 'promise-executor'
  // research: track-01 L190, track-05 L441
  /**
   * Formats `.each` titles.
   * Jest: jest-each (`%p` pretty, `%#`, `$var`). Vitest: `%#`/`%$`, `$var` unquoted, `%p` literal.
   */
  readonly formatEachTitle: Behaviour<FormatEachTitle>
  // research: track-05 L92 (the words), jest-circus 30.5 `utils.ts` (the formatting)
  /**
   * Prints a value inside a message the runtime builds (`Failed: <reason>` from `done(reason)`,
   * `Returned value: <value>` for a test that returns a non-promise). Jest: pretty-format with
   * `maxDepth: 3`. Vitest: unread (it has no `done` and ignores a returned value), so the neutral
   * printer.
   */
  readonly formatValue: Behaviour<FormatValue>
  // research: track-01 L191
  /** Maximum length of an interpolated `.each` value, or `null` for none. Jest: `null`. Vitest: 40. */
  readonly eachTitleTruncate: number | null
  /**
   * The members of `test` (and `it`) and `describe`, or `null` for core's own chain, where every
   * modifier (`only`, `skip`, `todo`, `concurrent`, `fails`, `failing`) gives the whole API again
   * and every node has `each`, `for`, `skipIf` and `runIf`. A list is every member path, each
   * `test.` or `describe.` and the members' names joined by dots, a member after its parent and in
   * the order `Object.keys` gives them; a node has exactly the members the list names under it, so
   * the tree is finite. Jest: the tree jest-circus 30.5.2 builds (`facade/test-api-shape`). Vitest
   * and neutral: `null`. Provino's own key.
   */
  readonly apiShape: readonly string[] | null
  // research: track-01 L192, track-05 L319
  /**
   * When a failed test retries, and whether the errors of the attempts that were retried are kept
   * on the result (the reporters print them from there). A file can set both for the tests that
   * declare no `retry` (`DefaultRetry`, Jest's `jest.retryTimes`: its `retryImmediately` is
   * `timing`, its `logErrorsBeforeRetry` is `keepEarlierErrors`); what it sets wins.
   * Jest: `deferred` (to the end of the suite; `immediate` with `retryImmediately`), earlier errors
   * dropped (kept with `logErrorsBeforeRetry`). Vitest: `immediate`, earlier errors kept.
   */
  readonly retry: {
    readonly timing: 'deferred' | 'immediate'
    readonly keepEarlierErrors: boolean
    /**
     * What a function given as a test's `retry.condition` does (a `RegExp` is always tested). `call`:
     * it is called with the last error after each failed attempt but the last, and `false` ends the
     * retries. `ignore-warn`: it is never called, every failure is retried, and the first retry
     * that skips it in a file warns, naming the test and giving `functionConditionWarning`. Vitest
     * 5.0.5 never calls it (recorded: `runtime/retry-condition-function`), and honouring it could
     * turn a green suite red, so its dialect keeps that outcome and warns. Neutral: `call`.
     * Jest: `call`, though nothing reads it there: Jest has no `retry` option on a test.
     * Neutral-only key; backed by `runtime/retry-condition-function` (Vitest) and a core test.
     */
    readonly functionCondition: 'call' | 'ignore-warn'
    /**
     * Under `functionCondition: 'ignore-warn'`, what the warning says after "The function given as
     * the retry.condition of "<test>" is not called: ": why, and how to get what the user wrote.
     * Nothing reads it under `call`. Neutral-only key; each dialect's value is pinned by its own
     * test.
     */
    readonly functionConditionWarning: string
  }
  // research: track-01 L193
  /**
   * Whether `.only` is allowed.
   * Jest: `always`. Vitest: `not-in-ci`.
   */
  readonly allowOnly: 'always' | 'not-in-ci'
  // research: track-01 L194, track-05 L317
  /** Default `maxConcurrency`. Jest: 5. Vitest: 5. */
  readonly maxConcurrency: number
  // research: track-01 L195, track-07 L462
  /**
   * An unawaited async assertion (`expect(p).resolves…`) still pending at test end. It could
   * be `expect.unawaitedAsyncAssertion`; it stays here because the executor decides the
   * outcome. Jest: `ignore`. Vitest: `fail`.
   */
  readonly unawaitedAsyncAssertion: 'ignore' | 'fail'
  // research: track-01 L196, track-05 L314
  /**
   * Whether a function returned from a hook runs as its teardown. Jest: `false`. Vitest: `true`.
   */
  readonly hookReturnsCleanup: boolean
  // research: track-11 L521
  /** Whether the dialect's globals are injected at all. Jest: `true`. Vitest: config `globals` (default `false`). */
  readonly injectGlobals: boolean
  /**
   * Which of the dialect's globals exist while `setupFiles` run: `'all'`, or only the names
   * listed; the rest are installed after `setupFiles` and before `setupFilesAfterEnv`. Jest 30.5:
   * `['jest']` (jest-runner runs `setupFiles` before jest-circus installs `describe`, `expect` and
   * the rest; `jest` is the module's own). Vitest 5.0 and neutral: `'all'` (Vitest has one kind of
   * setup file, run after its globals). Recorded: `fixtures/policy/core-globals-at-setup`.
   */
  readonly globalsBeforeSetupFiles: 'all' | readonly string[]
  /**
   * Under `firstArg: 'context'` the context is a function: calling it (a stray `done()`) throws an
   * `Error` with this text. `null` makes the context a plain object, with nothing to call.
   * Jest: `null` (it passes `done`, not a context). Vitest: `done() callback is deprecated, use
   * promise instead`. Recorded: `runtime/done-callback`, `runtime/context-shape`.
   */
  readonly doneDeprecatedMessage: string | null
  /** Collection. */
  readonly collect: {
    // research: track-05 L311
    /** When describe bodies run. Jest: `immediate`. Vitest: `deferred`. */
    readonly describeBody: 'immediate' | 'deferred'
    // B14 records the values.
    /** A describe callback that returns a value. Values are not recorded yet. */
    readonly describeReturnValue: 'error' | 'ignore'
    // research: track-05 L312
    /** A test or hook registered after collection. Jest: `fail-file`. Vitest: `warn-drop`. */
    readonly lateRegistration: 'fail-file' | 'warn-drop'
    // research: track-05 L312
    /** A describe with no tests. Jest: `fail-file-if-hooks`. Vitest: `fail-suite`. */
    readonly emptyDescribe: 'fail-file-if-hooks' | 'fail-suite' | 'allow'
    // Added in B07 from the runtime corpus (`collection-nested-test`); recorded in B14a.
    /**
     * `test`, `describe` or a hook called inside a running test: the call records the error on
     * that test and returns (`fail-test`), or throws (`throw`). Both fail the test; the body only
     * goes on under `fail-test`. Jest: `fail-test`. Vitest: `throw`.
     */
    readonly nestedInTest: 'fail-test' | 'throw'
    // Added in B07 from the runtime corpus (`collection-todo-with-fn`); recorded in B14a.
    /**
     * `test.todo(name, fn)`: a todo whose body never runs (`todo`), or an error at registration
     * (`throw`). Jest: `throw`. Vitest: `todo`.
     */
    readonly todoWithFn: 'throw' | 'todo'
    /**
     * What a test's or describe's name may be. `any`: anything, turned into a string (a function by
     * its name). `descriptor`: a string, a number, `undefined` or a named function or class;
     * anything else throws (jest-util's `convertDescriptorToString`). Every argument is checked
     * before the call asks whether a test is running. Jest: `descriptor`. Vitest and neutral: `any`.
     * Recorded: `facade/test-api-shape`.
     */
    readonly names: 'any' | 'descriptor'
    /**
     * How an argument error of `test`, `describe` or a hook is worded (`CollectErrorInfo`). `null`:
     * core's own words, on a `CoreError`. Otherwise the behaviour's message, on a plain `Error`
     * that keeps the code. Jest: a ref to `formatCollectError` (jest-circus 30.5.2's texts,
     * `facade/test-api-shape`). Vitest and neutral: `null`. Provino's own key.
     */
    readonly messages: Behaviour<FormatCollectError> | null
    /**
     * What `test.todo(name)` registers: a todo that never runs and is reported `todo` (`todo`), or
     * a test whose body is an empty function, which runs between the hooks and passes
     * (`empty-test`). Neutral, Jest and Vitest: `todo`. A Jest config that names jest-light-runner:
     * `empty-test` (that runner skips only a child whose mode is `skip`, so it calls the empty
     * function jest-circus gives a todo). Evidence: `cli/report-todo-only`,
     * `cli/light-runner-todo`.
     */
    readonly todo: 'todo' | 'empty-test'
    // Added in B07's review; recorded in B14a.
    /**
     * An invalid `.each` table (a value count that doesn't fill its columns, an empty table, no
     * test function): one failing test under the raw title, the rest of the file still running
     * (Jest), or lenient (Vitest drops an incomplete trailing row and registers nothing for an
     * empty table).
     */
    readonly eachTableError: 'failing-test' | 'lenient'
  }
  /** Hook failure and edge cases. */
  readonly hooks: {
    // research: track-05 L314
    /** After a failing `after*` hook. Jest: `continue`. Vitest: `abort-chain`. */
    readonly afterError: 'continue' | 'abort-chain'
    // research: track-05 L314, track-12 L528
    /**
     * A failing `beforeAll`.
     * Jest: `attach-to-tests`. Vitest: `skip-subtree`.
     */
    readonly beforeAllError: 'attach-to-tests' | 'skip-subtree'
    // research: track-12 L528 B14 records the values.
    /** Whether nested hooks still run after a `beforeAll` failure. Values are not recorded yet. */
    readonly nestedHooksAfterBeforeAllError: 'run' | 'skip'
    // research: track-05 L314
    /** A failing `afterAll`. Jest: `unhandled`. Vitest: `fail-suite`. */
    readonly afterAllError: 'unhandled' | 'fail-suite'
    // B14 records the values.
    /** Whether hook time counts against the test's timeout. Values are not recorded yet. */
    readonly timeoutCountsTestTimeout: boolean
    // research: track-12 L528
    /** Whether `beforeAll` runs for a block whose tests are all skipped. Jest: `run-before-all`. Vitest: `none`. */
    readonly skippedBlock: 'run-before-all' | 'none'
  }
  /** Concurrent tests. */
  readonly concurrency: {
    // research: track-05 L317
    /** How `test.concurrent` tests are grouped. Jest: `hoist-to-first`. Vitest: `consecutive`. */
    readonly grouping: 'hoist-to-first' | 'consecutive'
    // research: track-05 L317
    /** Whether `maxConcurrency` also limits hooks. Jest: `false`. Vitest: `true`. */
    readonly limitHooks: boolean
  }
  /** Error attribution. */
  readonly errors: {
    // research: track-05 L320
    /** An error after its test ended. Jest: `fail-owner`. Vitest: `report-run`. */
    readonly lateErrors: 'fail-owner' | 'report-run'
    /**
     * Where the runtime's process listeners (uncaught exceptions, rejections with no handler,
     * `rejectionHandled`) sit. `alongside`: beside the process's own, for the worker's life, so
     * every such error is the runtime's to charge. `per-file` (jest-circus 30.5.2's
     * `injectGlobalErrorHandlers` at `setup` and `restoreGlobalErrorHandlers` at `teardown`): while
     * a file runs they are the process's only ones (its own are taken off, and put back when the
     * file ends), and after the file an error Node reports is the process's own listeners'; the
     * runtime keeps listening, and charges it, only for an event the process has no listener of
     * its own for, where Jest's process would die on it. Jest: `per-file`
     * (`cli/rejection-after-run-process-listener`, `cli/rejection-during-run-process-listener`).
     * Vitest: `alongside`, not recorded.
     */
    readonly processListeners: 'alongside' | 'per-file'
    /**
     * Jest's `waitForUnhandledRejections` option: one macrotask after each hook and test body
     * ends, and before the file ends, before the owner's rejections are taken, so Node reports a
     * rejection a function left (it does so only once the microtask queue drains) while the
     * function's owner still takes it (jest-circus 30.5.2 `unhandledRejectionHandler.ts`,
     * `untilNextEventLoopTurn`). Jest: `false`, its default, and the Jest config reader sets it from
     * the config (`cli/rejection-wait-for-unhandled-rejections` with it on). Vitest: `false`, no
     * such option.
     */
    readonly waitForUnhandledRejections: boolean
    // research: track-05 L320
    /**
     * Whether `expect.hasAssertions` is checked on a test that already failed. Jest: `skip`. Vitest:
     * `skip` too (the recording `policy/core-outcomes` overruled the research's `check`). The two differ
     * on `expect.assertions(n)`, which Jest checks on a failed test and Vitest doesn't (recorded by
     * `expect/policies/assertions-count`): one key can't say so, and Vitest's policy adds the
     * count error Vitest wouldn't (a divergence draft).
     */
    readonly hasAssertionsWhenFailed: 'skip' | 'check'
  }
  /** `.only` scoping. */
  readonly focus: {
    // research: track-12 L528
    /** What `.only` narrows. Jest: `file`. Vitest: `suite`. */
    readonly scope: 'file' | 'suite'
    // research: track-12 L528
    /** A `.only` inside a skipped describe. Jest: `runs`. Vitest: `skipped`. */
    readonly insideSkip: 'runs' | 'skipped'
  }
  /** Result status. */
  readonly status: {
    // research: track-12 L528
    /** A `todo` test under a skipped describe. Jest: `skipped`. Vitest: `todo`. */
    readonly todoUnderSkip: 'skipped' | 'todo'
    // Added in B07's review; recorded in B14a.
    /**
     * What `.failing`/`.fails` reverses: the body's result only, so a hook error still fails the
     * test (Jest), or the whole attempt's, hooks and callbacks included, once the attempt is over
     * (Vitest). Under `attempt`, `onTestFailed` runs from the real result, before the reversal: it
     * runs when the body threw (the test then passes).
     */
    readonly expectFail: 'body' | 'attempt'
  }
  // Added in B07's review; recorded in B14a.
  /**
   * Which stack frame becomes a task's location: the frame that called the API (Jest), or the
   * first frame in the test file, so a test a helper registers points at the helper's call site
   * (Vitest).
   */
  readonly locationFrame: 'caller' | 'test-file'
  /** Custom hook ordering, or `null` to use `hookOrder` (an optional escape hatch). */
  readonly orderHooks: Behaviour<OrderHooks> | null
  /**
   * How a randomized run shuffles a suite's children (Jest's `--randomize`, `--seed`): builds the
   * shuffle of a file from the run's seed. `null`: the run cannot be randomized, and a file asked
   * to is refused (`CORE_INVALID_ARGUMENT`). Jest: a ref to `jestShuffle` (jest-circus's
   * xoroshiro128+ and Fisher-Yates, so a seed gives Jest's order). Provino's own key; the values
   * are backed by `cli/randomize-*`.
   */
  readonly shuffle: Behaviour<ShuffleFactory> | null
  /**
   * Shapes each error of a failed test before it is reported. `null`: reported as thrown. Jest: a
   * ref to `shapeTestError`, jest-circus's `formatNodeAssertErrors` (a `node:assert` AssertionError
   * reads `assert.equal(received, expected)`, `Expected value to be equal to:` and a diff, not
   * Node's own text). Provino's own key; the value is backed by `cli/node-assert`.
   */
  readonly shapeTestError: Behaviour<ShapeTestError> | null
  /**
   * How many microtask turns a promise chain a file left running gets between two of its
   * functions, by the boundaries the run passes on the way. Counted from the end of a function
   * (its return, or the settling of the promise it returned) to the start of the next one, the
   * turns are the sum of the boundaries passed: a test's end to its first `afterEach` is
   * `fnEnd + hookStart`, the last `afterEach` to the next test's first `beforeEach` is
   * `hookEnd + testEnd + testStart + hookStart`. Core counts the turns that pass and waits for the
   * rest, so the sum holds whatever its own code takes, up to the point where its own code takes
   * longer. All `0` waits for nothing and counts nothing.
   *
   * Jest: jest-circus 30.5.2 awaits each of its six event handlers at every event it dispatches
   * (`dispatch`, `state.ts`), so each event is 7 turns, around the promise plumbing of its calls
   * (`callAsyncCircusFn`'s `finally`, the `_callCircusHook` wrappers). A chain a test started gets
   * 20 turns before its `afterEach` (`runtime/microtask-turns`, under node and jsdom), where an
   * axios interceptor chain reaches a mock adapter and a React state update lands inside `act()`.
   * Vitest: `0` (not recorded yet). Provino's own key.
   */
  readonly boundaryTurns: BoundaryTurns
  /** The definition table behind fixtures and lazy variables. */
  readonly definitions: {
    // B25 open question 10.
    /**
     * Whether the test API carries `test.extend` and `test.override`. `expose`: it does, as
     * Vitest's `test` does. `absent`: it doesn't, so a Jest file that runs under Provino still runs
     * under Jest. Jest: `absent` (Jest 30.5 has no `test.extend`). Vitest
     * and neutral: `expose`. Provino's own key.
     */
    readonly extendApi: 'expose' | 'absent'
    /**
     * How a definition error is worded. `null`: core's own words, on a `CoreError`. Vitest: a ref
     * to its `FixtureParseError`, `FixtureDependencyError` and `FixtureAccessError` texts.
     * Jest and neutral: `null`. Provino's own key. The ref is loaded when the runtime is created, through the policy's
     * behaviour loader, because a registration error is thrown synchronously (under Vitest it is
     * the module the worker has already loaded for `formatEachTitle`).
     */
    readonly messages: Behaviour<FormatDefinitionError> | null
    /**
     * What a plain suite hook (`beforeAll`, `afterAll`, `aroundAll` not registered through an
     * extended test) may take where an extended one takes its fixtures. `pass-suite`: core passes
     * the suite there, whatever the parameter looks like. `refuse-fixtures`: a parameter that is an
     * object pattern is a request for fixtures it can't have, and the hook fails
     * (`suite-hook-no-context`), as Vitest 5.0.5's `validateSuiteHook` refuses it
     * (`runtime/fixture-suite-hook-access`). Vitest: `refuse-fixtures`. Jest and neutral:
     * `pass-suite`. Provino's own key.
     */
    readonly plainSuiteHook: 'pass-suite' | 'refuse-fixtures'
  }
}

/**
 * The microtask turns of each boundary between a file's functions (`CorePolicy.boundaryTurns`).
 * Each counts in the boundaries of every hook kind and test it applies to, sync or async.
 * @public
 */
export interface BoundaryTurns {
  /** Before a hook's function is called (jest-circus: `hook_start`). */
  readonly hookStart: number
  /** After a hook's function ended (`hook_success` or `hook_failure`, and its call's promise plumbing). */
  readonly hookEnd: number
  /** Before a test's function is called, once its `beforeEach` hooks are over (`test_fn_start`). */
  readonly fnStart: number
  /** After a test's function ended (`test_fn_success` or `test_fn_failure`, and its call's plumbing). */
  readonly fnEnd: number
  /**
   * As a test's attempt starts, before its first `beforeEach` (`test_start`, `test_started`, and
   * the `beforeEach` jest-circus's adapter registers for the mock flags, with its own two events).
   */
  readonly testStart: number
  /** As a test's attempt ends, after its last `afterEach` (`test_done`, and its unwinding). */
  readonly testEnd: number
  /**
   * How many of `testEnd`'s turns (or `retryEnd`'s, in a retry loop) pass before the attempt's
   * passing-assertion count is read and closed: an assertion a chain makes later counts in a later
   * test. It matters only under `expect.lateAssertionCounts: 'running-test'`, where a late
   * assertion moves to the test running when it lands, and it is capped at `testEnd` (or
   * `retryEnd`). Not a boundary of its own: it splits `testEnd`, so the sum to the next function is
   * the same. Jest: 2 (`test_done` awaits its first two handlers before the adapter's handler reads
   * `numPassingAsserts`; `expect/policies/assertion-count-window`). Neutral and Vitest: `0`.
   */
  readonly assertionCountRead: number
  /**
   * As a skipped or todo test is passed over (`test_skip`, `test_todo`, and the events around
   * them). Jest: 18 (`runtime/microtask-turns-skipped`). Vitest: `0`, not recorded yet.
   */
  readonly skippedTest: number
  /** As a suite starts (`run_describe_start`). Jest: 7 (`runtime/microtask-turns-describe`). Vitest: `0`. */
  readonly suiteStart: number
  /** As a suite ends (`run_describe_finish`). Jest: 9 (`runtime/microtask-turns-describe`). Vitest: `0`. */
  readonly suiteEnd: number
  /** As the file's run starts, counted from where the file's import settles (`run_start`, and the root block's start). Jest: 14 (`runtime/microtask-turns-run-start`). Vitest: `0`. */
  readonly runStart: number
  /** As a failed test's next attempt starts (`test_retry`). Jest: 7 (`runtime/microtask-turns-retry`). Vitest: `0`. */
  readonly retry: number
  /**
   * As a test's attempt ends inside jest-circus's retry loop (`rerunTest`), instead of `testEnd`:
   * the loop's `await _runTest(...)` has no `handleRetry` or `runTestWithContext` frames to unwind,
   * so an attempt there ends 2 turns sooner. Jest: 9 (`runtime/microtask-turns-retry`). Neutral and
   * Vitest: `0`.
   */
  readonly retryEnd: number
  /**
   * As jest-circus's retry loop ends, whether the test passed or ran out of retries (`rerunTest`
   * returns, and its caller awaits it). Jest: 1 (`runtime/microtask-turns-retry`). Neutral and
   * Vitest: `0`.
   */
  readonly retryExit: number
}
