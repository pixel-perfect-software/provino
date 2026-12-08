import type {
  EnvironmentConditions,
  FormatEachTitle,
  FormatValue,
  GlobalSetupFailure,
  Policy,
  SnapshotKey,
  SnapshotKeyToTestName,
} from '@provino/types'
import { deepFreeze } from './internal/objects.ts'
import { moduleRef } from './module-ref.ts'

/**
 * Where the neutral behaviours live, as an absolute `file:` URL (D21: a ref that crosses to a worker
 * is absolute, so nothing depends on where the worker resolves from). The package names itself
 * through its own `exports`, which works in source (`--conditions=provino-source`) and once built.
 */
const BEHAVIOURS: string = import.meta.resolve('@provino/policy/behaviours')

/**
 * The neutral dialect's policy: what Provino does with no dialect, and the base every layer
 * overrides. These are Provino's own choices, not Jest's or Vitest's ("better by default",
 * DECISIONS D7): mistakes fail loudly, state doesn't leak between tests, setup and teardown are
 * symmetric, and ESM semantics come first. `neutral.test.ts` pins the choices that matter most;
 * a comment beside a value gives its reason where it isn't obvious.
 * @public
 */
export const neutralPolicy: Policy = deepFreeze({
  core: {
    // Teardown unwinds setup, like a stack.
    hookOrder: {
      beforeAll: 'declaration',
      beforeEach: 'declaration',
      afterEach: 'reverse',
      afterAll: 'reverse',
    },
    eachHooksForConcurrent: true,
    firstArg: 'context',
    // A generator test whose body never runs would pass silently.
    allowGeneratorFns: false,
    // 0 conventionally means "no timeout".
    // Core's own words for a timeout (Vitest's, too).
    timeouts: {
      test: 5000,
      hook: 10000,
      teardown: 10000,
      catchSyncOverrun: true,
      zero: 'none',
      // Ours: a timeout a test or hook names for itself bounds it.
      perCall: 'apply',
      message: null,
    },
    nameSeparator: ' > ',
    testNamePatternFlags: '',
    // RSpec-style: an example without a body is pending.
    missingTestFn: 'todo',
    // Collection stays synchronous and deterministic.
    asyncDescribe: 'throw',
    nonPromiseReturn: 'fail',
    // No promise and no frame of its own around each call.
    callFrame: 'direct',
    formatEachTitle: moduleRef<FormatEachTitle>(BEHAVIOURS, 'formatEachTitle'),
    formatValue: moduleRef<FormatValue>(BEHAVIOURS, 'formatValue'),
    eachTitleTruncate: null,
    // Core's own chain: every modifier, `each`, `for`, `skipIf` and `runIf` on every node.
    apiShape: null,
    // A function `retry.condition` is called: a condition the user wrote is never silently dropped.
    retry: {
      timing: 'immediate',
      keepEarlierErrors: true,
      functionCondition: 'call',
      functionConditionWarning:
        'every failure is retried instead. Pass a RegExp (tested against the error message) to limit the retries.',
    },
    // A `.only` committed by mistake must not shrink a CI run.
    allowOnly: 'not-in-ci',
    maxConcurrency: 5,
    // An unawaited assertion would otherwise pass silently.
    unawaitedAsyncAssertion: 'fail',
    hookReturnsCleanup: true,
    // The neutral API is imported, not global.
    injectGlobals: false,
    // A setup file sees what the test file sees.
    globalsBeforeSetupFiles: 'all',
    doneDeprecatedMessage: null,
    collect: {
      describeBody: 'immediate',
      describeReturnValue: 'error',
      lateRegistration: 'fail-file',
      emptyDescribe: 'allow',
      // A misplaced registration stops where it was made; the test fails either way.
      nestedInTest: 'throw',
      // A todo's body is kept for later, as RSpec's pending examples are.
      todoWithFn: 'todo',
      todo: 'todo',
      // Any value names a test; core's own words for an argument error.
      names: 'any',
      messages: null,
      // A broken table fails loudly, but only its own test.
      eachTableError: 'failing-test',
    },
    hooks: {
      // Run as much teardown as possible.
      afterError: 'continue',
      // Every affected test reports the failure; nothing is skipped silently.
      beforeAllError: 'attach-to-tests',
      nestedHooksAfterBeforeAllError: 'skip',
      afterAllError: 'fail-suite',
      timeoutCountsTestTimeout: false,
      skippedBlock: 'none',
    },
    concurrency: { grouping: 'consecutive', limitHooks: true },
    // An error a test left is charged to it even when Node reports it after the file and the
    // process has a listener of its own for it.
    errors: {
      lateErrors: 'fail-owner',
      processListeners: 'alongside',
      waitForUnhandledRejections: false,
      hasAssertionsWhenFailed: 'skip',
    },
    // An explicit skip wins over `.only`.
    focus: { scope: 'file', insideSkip: 'skipped' },
    // `.failing` asserts the body fails; a hook error is still a failure.
    status: { todoUnderSkip: 'todo', expectFail: 'body' },
    // A test a helper registers points at the line in the test file.
    locationFrame: 'test-file',
    orderHooks: null,
    shuffle: null,
    shapeTestError: null,
    // No turns are given or counted: the next function starts as soon as core's own code gets to it.
    boundaryTurns: {
      hookStart: 0,
      hookEnd: 0,
      fnStart: 0,
      fnEnd: 0,
      testStart: 0,
      testEnd: 0,
      assertionCountRead: 0,
      skippedTest: 0,
      suiteStart: 0,
      suiteEnd: 0,
      runStart: 0,
      retry: 0,
      retryEnd: 0,
      retryExit: 0,
    },
    // Fixtures are a test API Provino offers whatever the runner; core words its own errors.
    definitions: { extendApi: 'expose', messages: null, plainSuiteHook: 'pass-suite' },
  },
  lazy: { readInBeforeAll: 'error' },
  mock: {
    resetTo: 'original-impl',
    defaultName: 'fn()',
    // Calls, spies and stubs never leak into the next test.
    between: {
      order: ['restore', 'reset', 'clear', 'unstubEnvs', 'unstubGlobals'],
      clear: true,
      reset: false,
      restore: true,
      unstubEnvs: true,
      unstubGlobals: true,
    },
    classMockPrototype: 'chain-to-impl',
    spyNameFromMethod: true,
    functionName: 'impl-or-Mock',
    newCall: 'construct',
    valueShorthandsThrowOnNew: true,
    fnOfMockReturnsSame: true,
    copyStaticProps: true,
    settledResults: true,
    lastCallKey: 'always',
    clearReplacesStateObject: false,
    mockPropertyWritable: false,
    withImplementationReturnsMock: true,
    getImplPrefersOnce: true,
    spyReportsBridgeImpl: false,
    isMockAcceptsObjects: false,
    spyInstall: 'define',
    messages: {},
  },
  timers: {
    // Faking microtasks breaks promises.
    toFakeDefault: 'all-but-microtasks',
    loopLimit: 10000,
    fakeTemporal: true,
    legacyAvailable: false,
    legacy: null,
    enableGlobally: false,
    optionNames: 'to-fake',
    notFaked: 'throw',
    setSystemTimeWithoutFakes: 'fake-date-only',
    advanceToNextTimerHonorsSteps: true,
    facadeReturns: 'all',
    messages: {
      notFaked:
        'A function to advance timers was called but the timers APIs are not replaced with fake timers. Call `useFakeTimers()` first.',
    },
  },
  module: {
    factoryShape: 'namespace',
    rootMocksAutoApply: false,
    // Ours: read only under `rootMocksAutoApply`, which is off.
    rootMocksImporters: 'any',
    // Ours: a mock call is keyed by the file it resolves to; nothing reads it while `rootMocksAutoApply` is off.
    rootMockKey: 'file',
    automock: false,
    actual: 'async-import',
    resetModulesBetween: false,
    injectCjsGlobals: true,
    // compat: Node's module has `require`; the faster option is 'none', one defineProperty fewer per CommonJS evaluation.
    moduleRequire: 'own',
    // Tyler, 2026-11-23: neutral uses Node's interop (speed: no wrapping, and a native project sees
    // exactly what Node gives it). Jest keeps 'babel' and Vitest 'node', each set in its own dialect.
    interopDefault: 'node',
    resetModulesClearsMocks: false,
    awaitFactory: true,
    // Provino's own (D7): a require of a mock settles it at once when it can, so a sync
    // isolateModules callback can load what it mocks. Speed: no promise where none is needed.
    syncMocks: 'settle',
    // A missing export would otherwise read as `undefined`.
    missingFactoryExport: 'throw',
    requireVirtualFlag: false,
    virtualRelative: true,
    mockValueOwner: 'registration',
    // Ours: a factory that asks for its own module is told so, where re-entering would hide it.
    mockFactoryReentry: 'throw',
    mockResolveKind: 'import',
    // Ours (speed): an edge resolves as it is written, with no format lookup per importer.
    edgeResolveKind: 'as-written',
    // Ours (speed): no edge adds `module-sync` (a native environment's own list has it), so no
    // capability probe; lookups are as before.
    moduleSyncCondition: 'never',
    // Ours: Provino's module runner evaluates the project's files.
    engine: 'runner',
    // Ours: an asset or style import is a failed transform, as it always was; a native project turns
    // the built-in modules on (`nativeModulePolicy`).
    assetImports: 'off',
    // T2.6: R3 makes mock-aware inlining the default (D39, B13d Gap 11).
    mocksReachShared: true,
    // Ours: a mapping rule reaches the imports of a package Node loads, so a mapped module has one
    // copy; a rule that sends a name where Node would anyway inlines nothing.
    mappersReachShared: true,
    // Ours (speed): a shared package loads once per worker, whatever it reads while it loads (D127);
    // a native project turns it on (`nativeModulePolicy`, D221).
    reevaluateHookingExternals: false,
    // Ours (speed): a shared package that patches a global or builtin export stays shared too; a
    // native project turns it on (`nativeModulePolicy`, D221).
    reevaluatePatchingExternals: false,
    // Ours (speed): a module reset evaluates only the project's own modules again; a package in
    // node_modules keeps the instance the worker loaded.
    resetReachesExternals: false,
    // Ours: a frame keeps the name V8 gave it.
    stackFrameNames: 'engine',
    // Ours: a stack keeps every frame, Provino's own included.
    stackRunnerFrames: 'keep',
    // Ours: a stack's header is Node's own.
    stackHeader: 'engine',
    // Ours: a shared package loads through Node's loader as the process has it.
    nativeLoadPatches: 'apply',
    // Node's own `require.resolve` (speed: no mapper lookup first, one directory per path).
    requireResolvePaths: 'node',
    // Node's own `module` builtin (speed: nothing built per file).
    moduleBuiltin: 'node',
    vmThisContext: 'current',
    automockShape: 'deep',
    unmockedPathPatterns: [],
    // Empty: `@provino/mock` falls back to its own neutral text for every module message code.
    messages: {},
    // None: a name-mapper miss is a `module-not-found`.
    mapperMiss: null,
  },
  snapshot: {
    header: '// Provino Snapshot v1',
    legacyHeaders: [],
    key: moduleRef<SnapshotKey>(BEHAVIOURS, 'snapshotKey'),
    keyToTestName: moduleRef<SnapshotKeyToTestName>(BEHAVIOURS, 'snapshotKeyToTestName'),
    keyJoin: ' > ',
    hintJoin: ': ',
    dirName: '__snapshots__',
    extension: '.snap',
    format: { escapeString: false, printBasicPrototype: false, maxOutputLength: null, extra: {} },
    serializers: [],
    obsolete: { failLocal: false, failCI: true },
    obsoleteFiles: 'ignore',
    // Every failed snapshot of a test is reported, not only the first.
    mismatch: 'end-of-test',
    ciUpdate: 'none',
    updateEnvVar: null,
    throwErrorBody: 'message',
    inline: { indent: 'call', formatter: 'none', writer: null, prettierPath: null },
    printer: null,
    resolvePath: null,
    resolverFactory: null,
    contextView: null,
  },
  expect: {
    matcherNamespace: 'provino',
    pollFailsOnTimeout: true,
    diffContextLines: 5,
    valueFormatter: 'pretty-format',
    matcherTable: null,
    // Ours: an assertion made outside any test counts for no test.
    outsideTestCounts: 'drop',
    // Ours: an assertion that lands after its test ended counts for no test.
    lateAssertionCounts: 'drop',
    // Ours: the checks run after the last afterEach and the teardowns, before onTestFinished.
    endOfTestChecks: 'after-teardowns',
    assertionCalls: 'per-matcher-call',
    errorShape: 'assertion-error',
    // Ours: `.resolves`/`.rejects` check their value where they are read, as the error shape's runner does.
    settlementCheck: 'at-read',
    // Ours: `expect(value, message)` labels a failure, as a Vitest suite writes it (no recorded
    // claim: a neutral-only value).
    messageArgument: true,
    equality: { errors: 'assert', invalidDate: 'equal' },
    soft: true,
    poll: { enabled: true, intervalMs: 50, timeoutMs: 1000 },
    requireAssertions: false,
    expand: false,
  },
  orchestrator: {
    include: ['**/*.{test,spec}.?(c|m)[jt]s?(x)'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    bail: { checkAfter: 'test' },
    watchDefault: 'never',
    watch: { initialRun: 'all', interruptedFiles: 'report' },
    // Ours: no neutral provider yet; a selection by changed files is refused (T11.16).
    changedFiles: null,
    affected: {
      // Ours: the lexer of `@provino/loader/graph` (speed).
      extractor: null,
      // Ours: a mock beside the file it mocks is an edge; a root mock found by name is not.
      mockEdges: { dir: '__mocks__', adjacent: true, byName: false },
      // Ours: a change to a project's own inputs reruns every file of it.
      invalidateAll: 'project-inputs',
      // Ours: a fresh record of a file's loaded modules beats a rescan (speed: fewer files run).
      graph: 'recorded-then-static',
      // Ours: an edge resolves as the project's workers load the file, with its environment's
      // export conditions (correctness: the selection follows what runs).
      conditions: 'environment',
    },
    globMatchesOn: 'root-relative-path',
    // Ours: a file where nothing ran is skipped.
    todoOnlyFile: 'skip',
    // Ours (Tyler's decision, B23e): a file that declares no test fails, as Jest's and Vitest's do,
    // unless the run passes with no tests (`--passWithNoTests`): the rule Vitest 5.0.5's `runFiles`
    // applies (`runner/run.ts`: "No test suite found in file"), where Jest's has no exception. A
    // helper under `__tests__` or an `it` that was never written is a mistake to hear about, and
    // `passWithNoTests` is the run's own way to say none is expected.
    noTestsFile: 'fail-unless-pass-with-no-tests',
    // Ours: no call site is kept with a console write.
    consoleOrigin: 'none',
    console: 'capture',
    // Ours: a file's `process` listeners and `env` changes stay in the file.
    processObject: 'per-file',
    // Ours: a window's nodes are instances of the test's own `Object`, and a `DOMException` of its
    // `Error`.
    windowIntrinsics: 'worker',
    // Ours (#227): a window file's queued one-shot work runs while its window is there, and what is
    // left is cleared when it closes, so none of it throws into the next file's tests.
    windowFileWork: 'drain-then-cancel',
    // Ours (speed): a native file's late immediates run whenever they are due, with no turn spent.
    nodeImmediatesAtTeardown: 'leave',
    // Ours (speed): the process's own limit, so V8 captures 10 frames for each error.
    stackTraceLimit: null,
    // Ours: a native worker sets no variable for its number.
    workerIdVariable: null,
    passWithNoTests: false,
    exitCodes: { failure: 1, noTests: 1, unhandled: 1, usage: 2 },
    unhandledErrors: 'fail-run',
    coverageProvider: 'v8',
    coverageReporters: ['text', 'html', 'json'],
    slowTestThresholdMs: 300,
    // D207: `registry` for every environment, the DOM ones included, until the `realm` tier is
    // built (T2.8). The environment's exact global restore (`populateGlobal`, `@provino/env-shared`)
    // keeps DOM globals from leaking between files under `registry`. `jsdom` and `happy-dom` get
    // `realm` back here when that tier ships. A dialect that sets no `byEnvironment` (Jest) inherits
    // this.
    isolationDefault: { default: 'registry', byEnvironment: {} },
    envDefault: 'node',
    environmentPragmas: ['provino-environment'],
    environmentConditions: moduleRef<EnvironmentConditions>(BEHAVIOURS, 'environmentConditions'),
    pool: { default: 'forks' },
    // Ours: a run is in band only when asked.
    inBand: { single: false, fastFileCount: 0, slowMs: 0 },
    // Ours: no runner to match, so the cheap split that keeps neighbouring files together (P32).
    shard: { fallback: 'path-slice' },
    sequence: { unknownFirst: true },
    // Ours, with Vitest's order and no wrapper text of its own beyond naming the hook.
    globalSetup: {
      signature: 'project-with-teardown',
      teardownOrder: 'reverse',
      // Ours: a shared path runs once, as the coordinator has always run it.
      sharedPath: 'once',
      failure: moduleRef<GlobalSetupFailure>(BEHAVIOURS, 'globalSetupFailure'),
    },
  },
  report: {
    displaySeparator: ' > ',
    defaultReporters: ['default'],
    failureTitleBullet: null,
    // Not recorded for Vitest yet (T11.16); the neutral reporters list a file's tests on request only.
    listTestsForSingleFile: false,
    resultStatusSkipped: 'skipped',
    skippedSuite: 'each-test',
  },
  coverage: {
    // compat (D212): the native `coverage.thresholds` is Jest's `coverageThreshold` shape, and the
    // grouping that shape means is the only one `checkThresholds` has; Vitest's (`all-files`,
    // `aggregate`) is B25's, so it stays Vitest's own. Not neutral-fast: no faster option exists yet.
    thresholdGrouping: 'every-match',
    globThresholdScope: 'per-file',
    includeUntestedByDefault: true,
    reportsDirectory: 'coverage',
    // speed: the only converter that exists until B25 builds the faster `'ast'`, so a native V8
    // run (D212) can convert. The Vitest dialect keeps its own `'ast'`.
    v8Conversion: 'v8-to-istanbul',
    v8HitCounts: false,
    // The offsets V8 counted, in the file as it is.
    v8Hashbang: 'kept',
    istanbulVariable: '__coverage__',
    thresholdMessages: {
      belowMinimum:
        'Coverage for {metric} ({actual}%) does not meet "{name}" threshold ({threshold}%)',
      aboveMaximumUncovered:
        'Uncovered count for {metric} ({actual}) exceeds {name} threshold ({threshold})',
      notFound: 'Coverage data for {path} was not found.',
    },
  },
})
