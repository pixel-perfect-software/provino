// The Jest 30.5 dialect value (T1.8's Jest half). Policy values only: no config reader, flags or
// facades yet (T11.x, B14/B17). Every value matches Jest 30.5.2, and the evidence for each is in
// `@provino/harness`'s `src/policy-truth/claims/` (T1.7, CLAUDE.md non-negotiable 2): a golden
// recorded from the real Jest, a corpus check a flipped value fails, our own key with its test, or
// a `pending` entry naming its owner. `policy-truth.test.ts` fails when a value and its evidence
// disagree. A `research:` comment says where a value first came from; "corpus X agrees" names one
// of the corpus fixtures the claim lists.
//
// Keys left out, so the neutral value stands. Setting one would be inventing a Jest value.
//
// - Recorded equal to the neutral value: none now. (`timers.notFaked` and `setSystemTimeWithoutFakes`
//   were here; B14a recorded Jest's and sets them. `module.missingFactoryExport` and
//   `module.messages` were too; B13b sets them. `timers.facadeReturns` and `timers.fakeTemporal`
//   were; B17a records them as `mocking/timers-facade` and `policy/timers-temporal`.)
// - The same as the neutral value, so there is nothing to override:
//   core.orderHooks (`null`: `hookOrder` decides), snapshot.resolvePath (`null`: the default
//   layout; Jest's is the user's `snapshotResolver`), snapshot.serializers (`[]`: Jest's is the user's list),
//   core.retry.functionConditionWarning (Jest has no `retry.condition` to warn about),
//   orchestrator.isolationDefault.byEnvironment (see there).
import { defineDialect, moduleRef } from '@provino/policy'
import type {
  ChangedFilesProvider,
  DependencyExtractorFactory,
  Dialect,
  EnvironmentConditions,
  EnvironmentResolver,
  FormatCollectError,
  FormatEachTitle,
  FormatMapperMiss,
  FormatTimeout,
  FormatValue,
  GlobalSetupFailure,
  GlobalsFactory,
  InlineSnapshotWriterFactory,
  LegacyTimersFactory,
  ModuleScopeFactory,
  PolicyOverrides,
  ShapeTestError,
  ShuffleFactory,
  SnapshotKey,
  SnapshotKeyToTestName,
  SnapshotPrinterFactory,
  SnapshotResolverFactory,
  SnapshotViewFactory,
} from '@provino/types'
import { jestExpectPolicy } from './expect-policy.ts'
import { jestHoistPolicy } from './hoist-policy.ts'
import { jestMockPolicy } from './mock-policy.ts'

/** This package's worker entry, resolved once (`RESOLVE_CALL` reads the literal call). */
const RUNTIME = import.meta.resolve('@provino/dialect-jest/internal/runtime')

/**
 * The members of jest-circus 30.5.2's `test` (`it` is the same object) and `describe`, as
 * `facade/test-api-shape` recorded them: `core.apiShape`.
 */
const JEST_API_SHAPE: readonly string[] = [
  'test.todo',
  'test.each',
  'test.failing',
  'test.failing.each',
  'test.only',
  'test.only.each',
  'test.only.failing',
  'test.only.failing.each',
  'test.skip',
  'test.skip.each',
  'test.skip.failing',
  'test.skip.failing.each',
  'test.concurrent',
  'test.concurrent.each',
  'test.concurrent.only',
  'test.concurrent.only.each',
  'test.concurrent.only.failing',
  'test.concurrent.only.failing.each',
  'test.concurrent.skip',
  'test.concurrent.skip.each',
  'test.concurrent.skip.failing',
  'test.concurrent.skip.failing.each',
  'test.concurrent.failing',
  'test.concurrent.failing.each',
  'describe.each',
  'describe.only',
  'describe.only.each',
  'describe.skip',
  'describe.skip.each',
]

/**
 * Jest 30.5's policy: every key the research gives a Jest value for, layered over the neutral
 * policy by `resolvePolicy`. This is `jestDialect.policy`, typed as the overrides it is (a
 * `Dialect`'s own `policy` is the overrides or a factory).
 * @public
 */
export const jestPolicy: PolicyOverrides = {
  core: {
    // research: track-05 L313 (runtime corpus `hook-order` agrees)
    hookOrder: {
      beforeAll: 'declaration',
      beforeEach: 'declaration',
      afterEach: 'declaration',
      afterAll: 'declaration',
    },
    // research: track-05 L315 (runtime corpus `concurrent-grouping` agrees)
    eachHooksForConcurrent: false,
    // research: track-05 L316
    firstArg: 'done-if-arity',
    // research: track-01 L183
    allowGeneratorFns: true,
    // research: track-05 L315, L318 (runtime corpus `timeouts` agrees on catchSyncOverrun)
    // research: jest-circus 30.5 `test.timeout || testTimeout` (B07 review) for `zero`
    timeouts: {
      test: 5000,
      hook: 5000,
      teardown: 5000,
      catchSyncOverrun: false,
      zero: 'default',
      // Provino's own key: jest-circus bounds a test or hook by the timeout it names.
      perCall: 'apply',
      // jest-circus 30.5.2's `_makeTimeoutMessage` (`src/runtime/timeout-message.ts`): `thrown:
      // "Exceeded timeout of 5000 ms for a test.` and its advice (`runtime/timeouts`,
      // `runtime/done-callback`, `runtime/done-hooks`).
      message: moduleRef<FormatTimeout>(RUNTIME, 'formatTimeout'),
    },
    // research: track-05 L321
    nameSeparator: ' ',
    // research: track-01 L186
    testNamePatternFlags: 'i',
    // research: track-05 L312 (runtime corpus `collection-missing-fn` agrees)
    missingTestFn: 'throw',
    // research: track-05 L311 (runtime corpus `collection-async-describe` agrees)
    asyncDescribe: 'throw',
    // research: track-01 L189
    nonPromiseReturn: 'fail',
    // jest-circus 30.5.2's `callAsyncCircusFn` calls each test and hook inside `new Promise`, and co
    // runs a generator's first step inside its own (runtime corpus `promise-executor-frame`).
    callFrame: 'promise-executor',
    // jest-each 30.5.2's `formatTitle` and `interpolateVariables` (`src/each/`), exported by `/runtime`.
    formatEachTitle: moduleRef<FormatEachTitle>(RUNTIME, 'formatEachTitle'),
    // jest-circus 30.5's `prettyFormat(value, { maxDepth: 3 })` (`src/runtime/format-value.ts`) in the
    // messages `done` and a non-promise return build (runtime corpus `done-callback` agrees).
    formatValue: moduleRef<FormatValue>(RUNTIME, 'formatValue'),
    // jest-circus 30.5.2's `shuffleArray` over pure-rand's xoroshiro128+ (`src/runtime/shuffle.ts`):
    // `--randomize --seed=N` gives Jest's order (`cli/randomize-seed-flat` and `-30` agree).
    shuffle: moduleRef<ShuffleFactory>(RUNTIME, 'jestShuffle'),
    // jest-circus 30.5.2's `formatNodeAssertErrors` (`src/runtime/node-assert-errors.ts`): a failed
    // `node:assert` call prints `assert.equal(received, expected)` and a diff (`cli/node-assert`).
    shapeTestError: moduleRef<ShapeTestError>(RUNTIME, 'shapeTestError'),
    // The microtask turns jest-circus 30.5.2 puts between a file's functions. These are not tuned: each
    // value is the cost of the awaits one boundary passes in `jest-circus/build/index.js`, and the
    // recorded trace lines (the runtime corpus runs core against each one, every line) are sums of
    // them, so every value is over-determined by more lines than it has digits to fit.
    //  - An event costs 7 turns: `dispatch` (L1116) awaits each of six handlers (L1117-L1119) and
    //    its own promise is awaited by the caller. `hookStart` (`hook_start`), `fnStart`
    //    (`test_fn_start`) and `suiteStart` (`run_describe_start`, L728) are one event each: 7.
    //    `runtime/microtask-turns` lines `beforeEach -> beforeEach` 21 = hookEnd 14 + hookStart 7.
    //  - The recordings fix the sums below; how each splits among its boundaries follows circus's code:
    //    `hookEnd` 14 = `hook_success` (7) + the `_callCircusHook` and `callAsyncCircusFn` awaits (7);
    //    `fnEnd` 13 = `test_fn_success` (7) + 6; `testEnd` 11 = `test_done` (7) + 4;
    //    `testStart` 35 = `test_start` (L858), `test_started` (L882), the adapter's root `beforeEach`
    //    with its two events, and the unwinding. `sync test -> afterEach` 20 = fnEnd 13 + hookStart 7;
    //    `afterEach -> beforeEach` 67 = hookEnd 14 + testEnd 11 + testStart 35 + hookStart 7;
    //    `test -> test` 66 = fnEnd 13 + testEnd 11 + testStart 35 + fnStart 7: four sums, six values.
    //  - `skippedTest` 18: `test_start` and `test_skip` (L858, L869; a todo's `test_todo` L876 is the
    //    same, a todo and a skip both recorded at 18), 14 turns of events and 4 of frames.
    //    `microtask-turns-skipped` has one skip, one todo, three in a row (54) and one beside hooks (36).
    //  - `suiteEnd` 9 = `run_describe_finish` (L850, 7) + 2. `microtask-turns-describe`: afterAll ->
    //    next test 65 = hookEnd 14 + suiteEnd 9 + testStart 35 + fnStart 7, and four more lines agree.
    //  - `runStart` 14 = `run_start` (L585) and the root block's `run_describe_start` (7 each);
    //    `microtask-turns-run-start` (to a `beforeAll`: 14 + hookStart 7 = 21) and `-run-start-test`
    //    (to a test: 14 + testStart 35 + fnStart 7 = 56) are two sums for the one value.
    //  - `retry` 7 = `test_retry` (L769), one event. `retryEnd` 9 = `testEnd` less the two frames
    //    `runTestWithContext` (L792-L795) and the child loop's await (L806) add and `rerunTest`'s
    //    loop (L764-L775, L830-L831) does not have. `retryExit` 1 = the loop's return awaited by its
    //    caller. `microtask-turns-retry`: its six lines (66, 73, 73, 71, 81, 71) are sums of those values.
    //  - `assertionCountRead` 2: `test_done` awaits `eventHandler` and `formatNodeAssertErrors` (one
    //    turn each) before the adapter's handler reads `numPassingAsserts` (`jestAdapterInit.js`
    //    L2380); an environment's `handleTestEvent` comes after it. Split from `testEnd` (and
    //    `retryEnd`), not added: `expect/policies/assertion-count-window` and its
    //    `env/...-handle-test-event` twin (a chain of 1 to 20 hops after a sync, async or failing body
    //    or the last afterEach: counted up to 14, 15, 14, 15 hops, and 3 more with the environment).
    boundaryTurns: {
      hookStart: 7,
      hookEnd: 14,
      fnStart: 7,
      fnEnd: 13,
      testStart: 35,
      testEnd: 11,
      assertionCountRead: 2,
      skippedTest: 18,
      suiteStart: 7,
      suiteEnd: 9,
      runStart: 14,
      retry: 7,
      retryEnd: 9,
      retryExit: 1,
    },
    // Jest 30.5 has no `test.extend`: a Jest file that runs here runs under Jest too (B25 open
    // question 10).
    // A plain suite hook gets the suite, as core always passes it.
    definitions: { extendApi: 'absent', messages: null, plainSuiteHook: 'pass-suite' },
    // Jest passes `done`, not a context: nothing to call (runtime corpus `done-callback` agrees).
    doneDeprecatedMessage: null,
    // research: track-01 L191 (`none`)
    eachTitleTruncate: null,
    // jest-circus 30.5.2's `test` and `describe` (`index.ts` L28-L45, L135-L250) as Jest's
    // globals have them, in `Object.keys` order (`facade/test-api-shape`): a finite tree, so a
    // package that walks the members ends.
    apiShape: JEST_API_SHAPE,
    // research: track-05 L319. `functionCondition` is the neutral `call`: Jest's `jest.retryTimes`
    // has no `condition`, so nothing reads it, or `functionConditionWarning` (left at the neutral
    // text): their claims are `own`.
    retry: {
      timing: 'deferred',
      keepEarlierErrors: false,
      functionCondition: 'call',
    },
    // research: track-01 L193
    allowOnly: 'always',
    // research: track-05 L317
    maxConcurrency: 5,
    // research: track-07 L462
    unawaitedAsyncAssertion: 'ignore',
    // research: track-05 L314 (runtime corpus `hook-teardowns` agrees)
    hookReturnsCleanup: false,
    // research: track-11 L521
    injectGlobals: true,
    // jest-runner runs `setupFiles` before jest-circus installs its globals; `jest` is each
    // module's own (`policy/core-globals-at-setup`).
    globalsBeforeSetupFiles: ['jest'],
    collect: {
      // research: track-05 L311 (runtime corpus `describe-body` agrees)
      describeBody: 'immediate',
      // research: track-05 Findings L46 (runtime corpus `collection-describe-return-value` agrees)
      describeReturnValue: 'error',
      // research: track-05 L312 (runtime corpus `collection-test-after-start` agrees)
      lateRegistration: 'fail-file',
      // research: track-05 L312 (runtime corpus `collection-describe-hooks-only` agrees)
      emptyDescribe: 'fail-file-if-hooks',
      // research: track-05 L47 (runtime corpus `collection-nested-test` agrees)
      nestedInTest: 'fail-test',
      // research: track-05 L57 (runtime corpus `collection-todo-with-fn` agrees)
      todoWithFn: 'throw',
      // jest-util's `convertDescriptorToString`: a name that isn't a string, number, `undefined` or
      // named function throws (`facade/test-api-shape`).
      names: 'descriptor',
      // jest-circus 30.5.2's argument errors (`index.ts` L53-L60, L102-L103, L173-L211), checked
      // before the nesting check (`facade/test-api-shape`, at collection and inside a test).
      messages: moduleRef<FormatCollectError>(RUNTIME, 'formatCollectError'),
      // jest-circus reports a todo as `todo` and never calls it (`cli/report-todo-only`).
      todo: 'todo',
      // research: jest-each 30.5 registers one failing test for a bad table (B07 review)
      eachTableError: 'failing-test',
    },
    hooks: {
      // research: track-05 L314 (runtime corpus `hook-failures` agrees)
      afterError: 'continue',
      // research: track-05 L314 (runtime corpus `hook-failures` agrees)
      beforeAllError: 'attach-to-tests',
      // research: track-12 L528 (runtime corpus `hook-failures` agrees)
      nestedHooksAfterBeforeAllError: 'run',
      // research: track-05 L314 (runtime corpus `hook-failures-after-all` agrees)
      afterAllError: 'unhandled',
      // research: not in the research; Jest gives hooks their own timeout
      timeoutCountsTestTimeout: false,
      // research: track-12 L528
      skippedBlock: 'run-before-all',
    },
    concurrency: {
      // research: track-05 L317 (runtime corpus `concurrent-grouping` agrees)
      grouping: 'hoist-to-first',
      // research: track-05 L317
      limitHooks: false,
    },
    // research: track-05 L320. processListeners: jest-circus 30.5.2 `globalErrorHandlers.ts`, the
    // runtime's listeners are the process's only ones while a file runs, and an error Node reports
    // after it is the process's own listeners' (`cli/rejection-after-run-process-listener`,
    // `cli/rejection-during-run-process-listener`). waitForUnhandledRejections: Jest's default; the
    // config reader sets it from the config (`cli/rejection-wait-for-unhandled-rejections`)
    errors: {
      lateErrors: 'fail-owner',
      processListeners: 'per-file',
      waitForUnhandledRejections: false,
      hasAssertionsWhenFailed: 'skip',
    },
    // research: track-12 L528
    focus: { scope: 'file', insideSkip: 'runs' },
    // research: track-12 L528; expectFail from jest-circus 30.5 `_callCircusTest` (B07 review)
    status: { todoUnderSkip: 'skipped', expectFail: 'body' },
    // research: jest-circus 30.5 takes the caller frame (B07 review)
    locationFrame: 'caller',
  },
  lazy: {
    // research: track-01 L197
    readInBeforeAll: 'error',
  },
  mock: jestMockPolicy,
  timers: {
    // research: track-01 L202, track-04 L348 (`excludeFromDefaultToFake: []`)
    toFakeDefault: 'all',
    // research: track-01 L203, track-04 L349
    loopLimit: 100000,
    // research: track-01 L205
    legacyAvailable: true,
    // @jest/fake-timers 30.5.2 `legacyFakeTimers.ts`, vendored in `legacy-timers/` and loaded only
    // when a test or the config asks for it (D240); recorded: `mocking/timers-legacy*`.
    legacy: moduleRef<LegacyTimersFactory>(RUNTIME, 'jestLegacyTimers'),
    // research: track-01 L206
    enableGlobally: false,
    // research: track-04 L350
    optionNames: 'do-not-fake',
    // research: track-04 L353
    advanceToNextTimerHonorsSteps: true,
    // Without fake timers an advance call and setSystemTime warn and do nothing
    // (`policy/timers`); the neutral value throws.
    notFaked: 'warn',
    setSystemTimeWithoutFakes: 'warn-noop',
    // Faked when the environment has a `Temporal` (@sinonjs/fake-timers 15.4 puts it in `timers`).
    fakeTemporal: true,
    // `useFakeTimers`, `useRealTimers` and `setTimerTickMode` return `jest`; the rest return nothing.
    facadeReturns: 'lifecycle',
    // @jest/fake-timers 30.5.2 `modernFakeTimers.ts` `_checkFakeTimers`; the frames follow `{stack}`.
    messages: {
      notFaked:
        "A function to advance timers was called but the timers APIs are not replaced with fake timers. Call `jest.useFakeTimers()` in this test file or enable fake timers for all tests by setting 'fakeTimers': {'enableGlobally': true} in Jest configuration file.\nStack Trace:\n{stack}",
    },
  },
  module: {
    // research: track-01 L207, track-04 L308 (a factory returns `module.exports`)
    factoryShape: 'module-value',
    // research: track-02 L453, track-04 L311
    rootMocksAutoApply: true,
    // Recorded, Jest 30.5.2: `resolve/haste-mock-esm` (an ES module's import of a name a `__mocks__`
    // file has gets the real package; a file run as CommonJS gets the mock). Compat.
    rootMocksImporters: 'commonjs',
    // Recorded, Jest 30.5.2: `module/root-mock-by-name` (a mock call on a name with a root `__mocks__`
    // file reaches an importer whose `require` resolves to another installed copy). Compat; the
    // faster option is `file`: the cost is one map lookup per edge, and only once a name-keyed mock
    // exists.
    rootMockKey: 'mock-name',
    // research: track-01 L209
    automock: false,
    // research: track-01 L210
    actual: 'sync-require',
    // research: track-01 L213
    resetModulesBetween: false,
    // research: track-01 L214
    injectCjsGlobals: true,
    // Recorded, Jest 30.5.2: `module/module-require` (jest-runtime's `ModuleExecutor.exec` defines
    // `module.require` as the module's own `require`, non-enumerable).
    moduleRequire: 'own',
    // research: track-02 L452
    interopDefault: 'babel',
    // research: track-02 L454
    resetModulesClearsMocks: false,
    // research: track-04 L309
    awaitFactory: false,
    // Provino's own key (D7), read only under awaitFactory: Jest's factories are synchronous, so
    // nothing reads it; the refusal keeps the sync path as it was.
    syncMocks: 'refuse',
    // research: track-04 L313
    requireVirtualFlag: true,
    // research: track-04 L313 (mod corpus agrees: `mod-virtual-static`)
    virtualRelative: true,
    // Recorded, Jest 30.5.2: `mod-reregister` (a second `doMock` after a load leaves the next load on
    // the first factory's value) and `mod-reset-modules` (`resetModules()` runs the factory again).
    // The value lives in `ModuleRegistries.mockRegistry`.
    mockValueOwner: 'module-registry',
    // Recorded, Jest 30.5.2: `module/mock-factory-reentry` (a factory whose actual module requires
    // the mocked one runs twice, the inner require gets the partly loaded actual module, and one
    // that never stops overflows the stack). jest-runtime's `requireMock` has no guard. Compat.
    mockFactoryReentry: 're-enter',
    // Recorded, Jest 30.5.2: `mod-conditions` (a `require`-only package mocks, an `import`-only one is not found).
    mockResolveKind: 'require',
    // Recorded, Jest 30.5.2: `env/conditions-import-node`, `-jsdom`, `-custom` (an `import` in a file
    // Jest runs as CommonJS takes the `require` entry) and `-esm` (an ES module's, the `import` one).
    edgeResolveKind: 'importer-format',
    // Recorded, Jest 30.5.2: `env/conditions-import-module-sync` (an ES module's edge takes the
    // `module-sync` entry). The `require` half is gated on Node's sync evaluation, as jest-runtime's
    // `supportsSyncEvaluate` (`Resolution.ts` L35-48), which differs by Node version: the loader's
    // `edge-kind.test.ts` holds the gate on its capability seam.
    moduleSyncCondition: 'import-and-sync-require',
    // Provino's own key: jest-runtime evaluates every module in a registry of its own, which only the
    // module runner gives. A config whose `runner` is `jest-light-runner` gets `native` from the
    // config reader (`node/to-neutral.ts`, recorded: `cli/light-runner-*`).
    engine: 'runner',
    // Provino's own key (D7): Jest maps an asset with `moduleNameMapper`, so an unmapped one fails the
    // file as it does in Jest. Only a project with no dialect has the built-in asset modules.
    assetImports: 'off',
    // Recorded, Jest 30.5.2: `mod-shared-dep` and `mod-shared-dep-root` (a mock reaches the packages that require it).
    mocksReachShared: true,
    // Recorded, Jest 30.5.2: `module/mapper-reach-shared` (a package in node_modules that requires a
    // mapped name gets the mapped copy, as jest-resolve maps every module's requests) and
    // `module/mapper-reach-target-per-file` (the mapped package is evaluated again in every file).
    // Compat; the faster option leaves such a package, and the mapped one, shared, with Node's
    // resolution.
    mappersReachShared: true,
    // Recorded, Jest 30.5.2: `ecosystem/rtl-cleanup` and `ecosystem/jest-canvas-mock` (jest-runtime
    // evaluates node_modules again in every file's registry, so a package's import-time hooks and
    // globals are the file's own; D127, P42).
    reevaluateHookingExternals: true,
    // Recorded, Jest 30.5.2: `ecosystem/load-time-global`, `ecosystem/msw-setup-file` and
    // `ecosystem/msw-node` (jest-runtime evaluates a package again on every file's fresh global, so
    // a key its load added or replaced is there in each file; B23f, D149 as amended, DV151).
    reevaluatePatchingExternals: true,
    // Recorded, Jest 30.5.2: `module/reset-modules-externals` (jest-runtime's registry holds
    // node_modules packages, and `resetModules` and `isolateModules` reach them: a package is
    // evaluated again with fresh state; D262). Compat; the faster option keeps them shared.
    resetReachesExternals: true,
    // jest-source-map names a frame after the map's name at its own position (`cli/failure-frames`).
    stackFrameNames: 'mapped-name',
    // A project's stack walk meets none of the runner's frames below its code (`cli/stack-runner-frames`).
    stackRunnerFrames: 'hide',
    // jest-source-map's formatter writes `<name>: <message>` above the frames (`cli/stack-header`;
    // compat: Node's own header is the faster one, and stays the neutral value).
    stackHeader: 'name-message',
    // jest-runtime loads a test's modules itself, so a patch of Node's loader made outside the test
    // files (Next.js's require hook) reaches none of them (`cli/module-patch-outer-realm`).
    nativeLoadPatches: 'skip',
    // jest-runtime's `require.resolve` with `paths`: the mapper first, each path from the requiring
    // file's directory and searched itself (`internals/cjsRequire.ts` `resolve`, L120-150;
    // `resolve/require-resolve-paths`).
    requireResolvePaths: 'importer-relative',
    // jest-runtime's `require('module')`: a class extending Node's `Module` whose `createRequire`
    // loads through the test's registry (`internals/cjsRequire.ts` `CoreModuleProvider`,
    // L203-L290; `module/module-builtin-class`). Compat; Node's object is the faster option.
    moduleBuiltin: 'registry',
    // Each test file runs in a vm context of its own (jest-environment-node), and `require('vm')` is
    // Node's, so a this-context call runs in the worker's main context (`module/vm-outer-context`),
    // whose `Buffer`, `ArrayBuffer` and `Uint8Array` the test's context shares and whose errors
    // include a failed `require`'s (`module/vm-outer-context-intrinsics`). Compat; the faster
    // option, `current`, makes no context.
    vmThisContext: 'outer',
    // research: track-04 L314
    automockShape: 'metadata',
    // research: track-04 L316
    unmockedPathPatterns: [],
    // research: track-04 L310 (mod corpus agrees: `mod-factory-shape`, reading `b` gives `undefined`)
    missingFactoryExport: 'undefined',
    // The registry's error texts, copied from the Jest 30.5 sources under `.refs/jest`.
    // research: track-04 L310 (mod corpus agrees)
    messages: {
      // jest-resolve `resolver.ts` L523 (`_throwModNotFoundError`), then the hint jest-runtime adds
      // in `internals/MockState.ts` L377 (`getModuleIdForMockRegistration`). `{from}` is the
      // importer's path relative to the root, as jest-resolve prints it.
      'module-missing':
        "Cannot find module '{specifier}' from '{from}'\n\nTo mock a module that does not exist on disk, pass `{virtual: true}` in the mock options. See https://jestjs.io/docs/jest-object#jestmockmodulename-factory-options",
      // The same without the hint, for `unmock`/`dontMock` of a missing module (`mod-unmock-missing`):
      // jest-resolve `resolver.ts` L523 (`_throwModNotFoundError`).
      'unmock-module-missing': "Cannot find module '{specifier}' from '{from}'",
      // jest-runtime `internals/MockState.ts` L552-L554 (`generateMock`); `{id}` is the module path.
      'automock-no-metadata':
        'Failed to get mock metadata: {id}\n\nSee: https://jestjs.io/docs/manual-mocks#content',
      // jest-runtime `internals/ModuleRegistries.ts` L132 (`enterIsolated`).
      'nested-isolation': '{caller} cannot be nested inside another {caller} or {other}.',
      // The loader's text for a transform error (B13c Gap 4): Babel's, which babel-jest throws as
      // `<file>: <message>` with no position. Recorded: `mod-factory-out-of-scope` (Jest 30.5.2).
      'transform-failed': '{file}: {message}',
      // The loader's text for a module that isn't found when its `require` runs: jest-resolve
      // `resolver.ts` L523 (`_throwModNotFoundError`), `{from}` relative to the root. Recorded:
      // `mod-root-package-uninstalled` ("load after dontMock").
      'module-not-found': "Cannot find module '{specifier}' from '{from}'",
      // The loader's text for `require.resolve(name, { paths })` finding the name from none of the
      // paths: jest-runtime `internals/cjsRequire.ts` L143-L147 (`resolve`). Recorded:
      // `resolve/require-resolve-paths` (`miss-message.txt`).
      'resolve-paths-not-found':
        "Cannot resolve module '{specifier}' from paths [{paths}] from {importer}",
      // jest-runtime's `require.resolve.paths` with no name or an empty one: `internals/cjsRequire.ts`
      // L174-L182 (`resolvePaths`). Recorded: `resolve/require-resolve-paths` (`paths-lists.txt`).
      'resolve-paths-name-missing':
        'The first argument to require.resolve.paths must be a string. Received null or undefined.',
      'resolve-paths-name-empty':
        'The first argument to require.resolve.paths must not be the empty string.',
      // jest-runtime's `module.register` and `module.registerHooks`: `internals/cjsRequire.ts`
      // L278-L288 (`getMockedModuleClass`). Recorded: `module/module-builtin-class`
      // (`observations.txt`).
      'module-hooks-unsupported':
        "module.{name}() is not supported in Jest: the hooks would attach to the module loader running Jest itself, not to the sandboxed require/import used by test code, and would stay registered for every later test file in this worker. Use Jest's own customization points (transform, resolver, moduleNameMapper) instead.",
      // The loader's text for a `node_modules` file with ES module syntax that
      // `transformIgnorePatterns` keep from the transform, when Node can't load it: jest-runtime
      // `internals/CjsLoader.ts` L336-L349 (`createRequireEsmError`), which Jest throws for every
      // such file it runs as CommonJS. Recorded: `cli/transform-node-modules-ignored`.
      'require-esm':
        'Must use import to load ES Module: {path}\n\nThe file contains ESM syntax (import/export) that could not be executed as CommonJS. Either:\n  - Configure a transform (e.g. babel-jest) that compiles this file to CommonJS (see https://jestjs.io/docs/code-transformation)\n  - If the file is in "node_modules", allow it to be transformed by adjusting "transformIgnorePatterns" (see https://jestjs.io/docs/configuration#transformignorepatterns-arraystring)\n  - Use Node v24.9+ where Jest supports require(esm) natively (see https://jestjs.io/docs/ecmascript-modules#require-of-esm)',
    },
    // jest-resolve `resolver.ts` L1024-L1052 (`createNoMappedModuleFoundError`): a
    // `moduleNameMapper` rule matched and none of its targets resolved. Recorded: `resolve/mapper-miss`.
    mapperMiss: moduleRef<FormatMapperMiss>(RUNTIME, 'formatMapperMiss'),
  },
  snapshot: {
    // research: track-01 L215, track-07 L468, track-11 L520
    header: '// Jest Snapshot v1, https://jestjs.io/docs/snapshot-testing',
    // Provino's own key (D249, DV242): Jest 29's guide link is read as the current header, where
    // Jest 30.5 calls it outdated (`@jest/snapshot-utils` 30.5.1 `build/index.js` L103-L106).
    legacyHeaders: ['// Jest Snapshot v1, https://goo.gl/fbAQLP'],
    // Jest 30's keys escape a line break in the name, and its inverse reads one back (D264,
    // compat): `snapshot/newline-names-*`. Native keys stay the neutral `${name} ${n}`.
    key: moduleRef<SnapshotKey>(RUNTIME, 'jestSnapshotKey'),
    keyToTestName: moduleRef<SnapshotKeyToTestName>(RUNTIME, 'jestSnapshotKeyToTestName'),
    // research: track-07 L469
    keyJoin: ' ',
    // research: track-07 L469
    hintJoin: ': ',
    // research: track-01 L217
    dirName: '__snapshots__',
    // research: track-01 L217
    extension: '.snap',
    // research: track-01 L218, track-07 L474 (no `maxOutputLength`: unlimited)
    format: { escapeString: false, printBasicPrototype: false, maxOutputLength: null, extra: {} },
    // research: track-07 L472 (track-01 L220 says `report` for both; Track 7's detail is used)
    obsolete: { failLocal: true, failCI: true },
    // Provino's own key (B23d B1, DV96): Jest's `cleanup` after the run
    // (`cli/report-snapshot-obsolete-file`).
    obsoleteFiles: 'report',
    // jest-snapshot's matchers call `dontThrow()` first, so a mismatch fails the test at its end (DV32,
    // D61).
    mismatch: 'end-of-test',
    // research: track-01 L220, track-07 L473
    ciUpdate: 'none',
    // research: track-07 L473 (only Vitest has `UPDATE_SNAPSHOT`)
    updateEnvVar: null,
    // research: track-07 L470
    throwErrorBody: 'message',
    inline: {
      // research: track-07 L471
      indent: 'column0',
      // research: track-07 L471
      formatter: 'prettier',
      // Provino's own key (B23d B1, D113, D122): jest-snapshot 30.5.2's writer, rebuilt, loaded in
      // the coordinator only when a run writes an inline snapshot.
      writer: moduleRef<InlineSnapshotWriterFactory>(
        import.meta.resolve('@provino/dialect-jest/internal/inline-snapshots'),
        'jestInlineSnapshotWriter',
      ),
      // Provino's own key: project data, filled by the config reader from `prettierPath`.
      prettierPath: null,
    },
    // Provino's own key (B23d B1): jest-snapshot 30.5.2's `SnapshotResolver.ts`, rebuilt.
    resolverFactory: moduleRef<SnapshotResolverFactory>(RUNTIME, 'jestSnapshotResolver'),
    // Provino's own key (B23e, D128, compat): `this.snapshotState` as jest-snapshot 30.5.2's
    // `SnapshotState` shows it to a matcher, over Provino's state (`jestSnapshotStateView` says
    // which members); `ecosystem/image-snapshot-*` hold jest-image-snapshot's reads and writes, and
    // `ecosystem/custom-snapshot-*` jest-snapshot's own matchers called from a custom one.
    contextView: moduleRef<SnapshotViewFactory>(RUNTIME, 'jestSnapshotStateView'),
    // Provino's own key (T7.10): Jest's `pretty-format` 30.5 with its plugin order, and its words.
    // Resolved here, so the worker's loader finds it from any package.
    printer: moduleRef<SnapshotPrinterFactory>(RUNTIME, 'jestSnapshotPrinter'),
  },
  expect: jestExpectPolicy,
  orchestrator: {
    // research: track-11 L68 (`testMatch` default; Track 1 L224 says `__tests__` plus `.test`/`.spec`)
    include: ['**/__tests__/**/*.?([mc])[jt]s?(x)', '**/?(*.)+(spec|test).?([mc])[jt]s?(x)'],
    // research: track-11 L68 (`testPathIgnorePatterns` default `['/node_modules/']`, a regular expression there and the same path as a glob here)
    exclude: ['**/node_modules/**'],
    // research: track-09 L557
    bail: { checkAfter: 'file' },
    // research: track-01 L226, track-09 L561
    watchDefault: 'never',
    // research: track-09 L560 (`all` with `--watchAll`)
    // `interruptedFiles`: TestScheduler.ts L138-L141 and L184-L187 drop a result once the watcher is interrupted.
    watch: { initialRun: 'changed', interruptedFiles: 'drop' },
    // jest-changed-files rebuilt; `provino`'s jest-changed.test.ts holds it to every `changed/*` golden.
    changedFiles: moduleRef<ChangedFilesProvider>(
      import.meta.resolve('@provino/dialect-jest/internal/affected'),
      'jestChangedFiles',
    ),
    affected: {
      // Haste's regex extractor (`changed/related-extractor-comments`, `-spread`).
      extractor: moduleRef<DependencyExtractorFactory>(
        import.meta.resolve('@provino/dialect-jest/internal/affected'),
        'jestDependencyExtractor',
      ),
      // jest-resolve-dependencies L57-99 (`changed/related-mock-adjacent`, `-mock-root`).
      mockEdges: { dir: '__mocks__', adjacent: true, byName: true },
      // Jest selects by the graph alone (`changed/related-config-file`, `-setup-file`).
      invalidateAll: 'none',
      // research: track-09 (pending T9.12: no recording tells it apart). Jest's selection is static (compat).
      graph: 'static',
      // `changed/related-exports-conditions`. SearchSource
      // passes no `conditions`, so defaultResolver.ts L181-187 falls back to require, node, default.
      conditions: 'none',
    },
    // jest-runtime reads the environment's `exportConditions()`; the coordinator can't build the
    // class, so the behaviour answers for the packages Jest ships and `customExportConditions`.
    environmentConditions: moduleRef<EnvironmentConditions>(RUNTIME, 'jestEnvironmentConditions'),
    // Ours: Jest's `testMatch` is picomatch on the absolute path (`policy/orchestrator-match-path`).
    globMatchesOn: 'absolute-path',
    // Jest marks a suite skipped only when every test is pending (`cli/report-todo-only`, DV50).
    todoOnlyFile: 'pass',
    // Jest's scheduler fails a file with no test results, "Your test suite must contain at least
    // one test." (jest-core `TestScheduler.ts` `onResult`; `cli/empty-test-file`), also under
    // `--passWithNoTests` (`cli/empty-test-file-pass-with-no-tests`).
    noTestsFile: 'fail',
    // Jest's BufferedConsole keeps the call site of every entry (`cli/report-default`).
    consoleOrigin: 'stack',
    // jest-runner buffers every console call for the reporters (`cli/report-default`).
    console: 'capture',
    // jest-util's `installCommonGlobals` gives every file its own copy of `process`: a later file
    // in the worker sees none of an earlier one's listeners or `env` changes
    // (`env/process-per-file-listeners`, `env/process-per-file-env`).
    processObject: 'per-file',
    // The test runs inside the window's vm context, so a jsdom node is an instance of the test's
    // `Object` and a `DOMException` of its `Error` (`env/realm-instanceof`, `env/realm-domexception`).
    windowIntrinsics: 'worker',
    // Ours (#227): a Jest project's window is its own environment class (D44), whose timers the
    // dialect cancels with the window itself (`runtime/window-timers.ts`).
    windowFileWork: 'outlives-file',
    // Jest's test context keeps its globals after the last test, so a callback Node's own
    // `setImmediate` runs late still finds them (`env/node-immediates-before-restore`); here the
    // worker's global is put back per file, so the callbacks run first.
    nodeImmediatesAtTeardown: 'drain',
    // jest-runner sets `Error.stackTraceLimit` to 100 in every test file's process (`cli/stack-runner-frames`).
    stackTraceLimit: 100,
    // jest-runner sets `JEST_WORKER_ID = '1'` in band and jest-worker gives each worker its 1-based
    // slot (`env/worker-id-in-band`, `env/worker-id-pool`).
    workerIdVariable: 'JEST_WORKER_ID',
    // research: track-01 L227
    passWithNoTests: false,
    // research: track-01 L228, track-09 L563; `usage` is `cli/unknown-flag` and `cli/bad-config`.
    exitCodes: { failure: 1, noTests: 1, unhandled: 1, usage: 1 },
    // research: track-01 L229
    unhandledErrors: 'fail-run',
    // research: track-01 L230, track-08 L516
    coverageProvider: 'istanbul',
    // research: track-01 L230, track-08 L519
    coverageReporters: ['json', 'text', 'lcov', 'clover'],
    // research: track-01 L231
    slowTestThresholdMs: 5000,
    // D283: each file runs in a vm context of its own, as on jest-environment-node 30.5.2: the
    // test's `Array` is not the main context's while `Buffer` is (`realm/node-context-globals`),
    // and `vm.runInThisContext` reaches a main context apart from the test's
    // (`module/vm-outer-context`). `byEnvironment` is ours (D6, D207): Provino's own jsdom and
    // happy-dom run in the worker's realm only, so a project that names one by its native name
    // stays at `registry` (a Jest environment class is named by its path and runs at `realm`).
    isolationDefault: {
      default: 'realm',
      byEnvironment: { jsdom: 'registry', 'happy-dom': 'registry' },
    },
    // research: track-01 L232
    envDefault: 'node',
    // research: track-08 L515
    environmentPragmas: ['jest-environment'],
    // research: track-09 L555 (`threads` with `workerThreads`)
    pool: { default: 'forks' },
    // Jest 30.5.2's `shouldRunInBand` (jest-core `testSchedulerHelper.ts`: `SLOW_TEST_TIME` 1000,
    // `tests.length <= 20`). A single file runs inline: `policy/orchestrator-run-in-band`.
    // `fastFileCount` and `slowMs` are recorded too, from runs over set perf-cache times:
    // `policy/orchestrator-in-band-fast-20`, `-fast-21` and `-slow-1000`.
    inBand: { single: true, fastFileCount: 20, slowMs: 1000 },
    // Recorded from Jest 30.5.2: `cli/shard-1-of-3`, `-2-of-3` and `-3-of-3` (jest-test-sequencer's
    // `shard`: the sha1 of the root-relative path, then slices by count).
    shard: { fallback: 'sha1-slice' },
    // research: track-09 L559
    sequence: { unknownFirst: true },
    // research: track-09 L564 (the signature); the other two are recorded (`cli/global-setup-projects`,
    // `cli/global-setup-throws` and its three siblings)
    globalSetup: {
      signature: 'global-and-project-config',
      teardownOrder: 'in-order',
      // `runGlobalHook` makes a `Set` of the paths: one two projects name runs once
      // (`cli/global-setup-sequence`).
      sharedPath: 'once',
      // `runGlobalHook` rewrites a thrown Error's message in place and prints anything else with
      // `prettyFormat(error, { maxDepth: 3 })`. The coordinator loads it, so it is a leaf of its
      // own and not the worker's whole `/runtime` entry.
      failure: moduleRef<GlobalSetupFailure>(
        import.meta.resolve('@provino/dialect-jest/internal/global-setup'),
        'globalSetupFailure',
      ),
    },
  },
  report: {
    // research: track-01 L233
    displaySeparator: ' › ',
    // research: track-01 L234, track-09 L562
    defaultReporters: ['default'],
    // Jest lists every test of a run of one file (`cli/report-single-file`).
    listTestsForSingleFile: true,
    // research: track-01 L234
    // Two spaces, the bullet, one space (`policy/report-default`; Track 1 had ' ●  ').
    failureTitleBullet: '  ● ',
    // research: track-11 L522
    resultStatusSkipped: 'pending',
    // jest-circus reports each test of a skipped describe (`policy/core-outcomes`).
    skippedSuite: 'each-test',
  },
  coverage: {
    // research: track-08 L517
    thresholdGrouping: 'every-match',
    // research: track-08 L518
    globThresholdScope: 'per-file',
    // Recorded from Jest 30.5.2: `coverage/babel-providers-sample` (with `collectCoverageFrom`,
    // the file no test imports is reported at zero)
    includeUntestedByDefault: true,
    // research: track-08 L520
    reportsDirectory: 'coverage',
    // research: track-08 F10 (Jest's v8 provider runs v8-to-istanbul; B23b records it)
    v8Conversion: 'v8-to-istanbul',
    // research: track-08 F10 (jest-runtime starts precise coverage with `callCount: true`)
    v8HitCounts: true,
    // Recorded from Jest 30.5.2: `coverage/v8-commonjs` (`greet.js`'s ranges sit one hashbang
    // before its code; `cli.ts`'s first line is an empty statement)
    v8Hashbang: 'removed',
    // Recorded from Jest 30.5.2: `coverage/istanbul-variable` (a test reads the counters there)
    istanbulVariable: '__coverage__',
    thresholdMessages: {
      // research: track-08 F11 (jest-reporters CoverageReporter.ts L271)
      belowMinimum:
        'Jest: Coverage for {metric} ({actual}%) does not meet "{name}" threshold ({threshold}%)',
      // research: track-08 F11 (CoverageReporter.ts L265)
      aboveMaximumUncovered:
        'Jest: Uncovered count for {metric} ({actual}) exceeds {name} threshold ({threshold})',
      // research: track-08 F11 (CoverageReporter.ts L448)
      notFound: 'Jest: Coverage data for {path} was not found.',
    },
  },
}

/**
 * The served specifiers a `moduleNameMapper` rule takes over. `@jest/globals` is answered before
 * the mapper (jest-runtime `requireModuleOrMock`), but `expect` and `@jest/expect` go through it as
 * any bare specifier does. Recorded: `resolve/alias-order`. `jest-mock` is not served at all: it
 * loads from the project like any package (`module/own-jest-mock`, `module/no-jest-mock`), so a
 * mapper rule for it is the resolver's (`resolve/alias-jest-mock`).
 * Jest's own runner takes a mapped `expect` too, which crashes every file (`resolve/alias-expect`,
 * `resolve/alias-jest-expect`); Provino's runner keeps its own and only the project's requires see
 * the mapped module (a proposed DIVERGENCE).
 */
const JEST_MAPPABLE_MODULES: readonly string[] = ['@jest/expect', 'expect']

/** The specifiers the Jest dialect serves from its facades (U9). */
const JEST_SERVED_MODULES: readonly string[] = ['@jest/globals', ...JEST_MAPPABLE_MODULES]

/**
 * The globals Jest 30.5 injects into a test file: jest-circus's (`describe`, `it`, `test`, the
 * hooks, their `f`/`x` aliases), `expect`, and the `jest` object. `jestGlobals` returns exactly
 * these keys.
 * research: jest-circus 30.5.2 `jestAdapterInit` (`globalsObject`), read from source, not recorded
 */
const JEST_GLOBAL_NAMES: readonly string[] = [
  'afterAll',
  'afterEach',
  'beforeAll',
  'beforeEach',
  'describe',
  'expect',
  'fdescribe',
  'fit',
  'it',
  'jest',
  'test',
  'xdescribe',
  'xit',
  'xtest',
]

/**
 * The Jest 30.5 dialect: its policy values and the globals it injects. The config reader, the CLI
 * flags and the `@jest/globals` facade come with T11.x and T11.10 (B14, B17).
 * @public
 */
export const jestDialect: Dialect<'jest'> = defineDialect({
  name: 'jest',
  version: '30.5',
  policy: jestPolicy,
  // Resolved here, so the worker's loader finds it from any package (a bare specifier would
  // resolve from @provino/policy).
  globals: {
    factory: moduleRef<GlobalsFactory>(RUNTIME, 'jestGlobals'),
    names: JEST_GLOBAL_NAMES,
  },
  // `createProjectLoader` hoists with it; `config` copies it to the worker by value (B13c).
  loader: { hoist: jestHoistPolicy },
  // A test file's `@jest-environment` docblock is resolved in the worker, from the project's root.
  environmentResolver: moduleRef<EnvironmentResolver>(RUNTIME, 'jestEnvironmentFor'),
  // Each module gets its own `jest`, as jest-runtime's `_createJestObjectFor(from)` does: a
  // `jest.mock` resolves from the module that calls it. Recorded: every Jest `mod-*` fixture whose
  // helper registers a mock (`mod-require-esm-helper`, `mod-adjacent`).
  moduleScope: {
    names: ['jest'],
    // jest-runtime answers `@jest/globals` itself (`requireModuleOrMock`), and `@jest/expect` and
    // `expect` from the framework's own registry (`FRAMEWORK_SINGLETON_MODULES`). `jest-mock` is an
    // ordinary module that loads from the project. `@jest/globals` never goes through
    // `moduleNameMapper` or the resolver; the others yield to a rule.
    modules: JEST_SERVED_MODULES,
    mappable: JEST_MAPPABLE_MODULES,
    factory: moduleRef<ModuleScopeFactory>(RUNTIME, 'jestModuleScope'),
  },
})
