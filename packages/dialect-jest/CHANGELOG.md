# @provino/dialect-jest

## 1.0.0-rc.1

### Patch Changes

- 15e2bf5: Newer versions of the packages Provino runs on: Oxc 0.163.0 (parser and transform), oxc-resolver 11.25.0, magic-string 1.5.0 and es-module-lexer 3.0.6, and, in the Jest add-on, Babel 7.29.19. A run behaves as before.
- Updated dependencies [4f9b02a]
- Updated dependencies [15e2bf5]
- Updated dependencies [665f4e8]
  - provino@1.0.0-rc.1

## 1.0.0-rc.0

### Minor Changes

- c3a230c: Narrow the API that semver promises ahead of 1.0. Breaking for 0.x users:
  
  - `provino/jest` and `provino/vitest` are removed. A config names the Jest dialect with `dialect: 'jest'` and never needs the dialect value; for the name to type-check, bring the add-on's declarations into the program with `import type {} from '@provino/dialect-jest'`.
  - The `dialects` config key is removed, and a config that sets it now fails with `CONFIG_UNKNOWN_KEY`. Use `dialect: 'jest'` instead.
  - `provino/environment`: `defineEnvironment` and the authoring types (`Environment`, `EnvironmentInstance`, `EnvironmentSetupContext`, `EnvironmentRealm`, `EnvironmentScope`, `EnvironmentTeardownReport`, `Pragmas`, `ProcessObject`, `WindowIntrinsics`) are no longer exported: a config can't name a custom environment yet.
  - `@provino/dialect-jest`'s `/node`, `/results`, `/runtime`, `/affected`, `/global-setup` and `/inline-snapshots` subpaths move to `/internal/*`. They are what `provino` loads from the add-on, with no API promise; import from the package root only.
  - `@provino/types`, `@provino/env-node`, `@provino/env-jsdom`, `@provino/env-happy-dom` and `@provino/dialect-vitest` no longer promise a stable API (`@provino/dialect-vitest` is experimental until the Vitest dialect lands). Import the types a config or reporter needs from `provino/config` (now also `ConfigCoverage`, `ConfigResolve`, `ConfigTimeouts`, `CoverageReporterName`, `IsolationTier`, `MetricThresholds`, `PoolKind`), `provino/environment` and `provino/reporters` (now also `ReporterEvents`, `ReporterHandlers`, `RunInfo`, `RunSummary`, `RunEndReason`, `FileInfo`, `FileResult`, `FileTask`, `SuiteTask`, `TestTask`, `RuntimeEventOf`, `CoverageSummary`, `SerializedError` and the types they reach). `FileInfo`, `RunInfo`, `CoverageSummary` and `CoverageTotals` are now `@public` (their members `FileInfo.expectedMs` and `RunInfo.workers` stay `@beta`).
  - `dialect: 'vitest'` is not available from a config until the Vitest dialect lands after 1.0: `provino vitest` refuses meanwhile, and `@provino/dialect-vitest` is experimental.
- 8495983: Settle the reporters, `run()` options and `provino run` flags ahead of 1.0 (D235). Breaking for 0.x users, each with its migration:
  
  - The `json` reporter name is gone from `provino run` and `run()`, which refuse it with a usage error naming the one to use: write `normalized-json` (`--reporter normalized-json`, `['normalized-json', { outputFile }]`). `provino jest --json` is unchanged.
  - `jsonReporter` is removed from `provino/reporters`: use `normalizedJsonReporter`.
  - `colour` is `color` everywhere it is an option or a field: `DetectOptions.color`, `OutputEnvironment.color`, `TextReporterOptions.color` and `RunRequest.color`; rename the key.
  - The `Style` alias is removed: use `TextStyle` (now exported from `provino/reporters`).
  - The `DefaultReporterOptions` alias is removed: use `TextReporterOptions`.
  - The env-var map type `Environment` of `provino/reporters` is renamed `EnvVars`; rename the import.
  - `junitReporter` and `normalizedJsonReporter` of `provino/reporters` no longer take `now`, and `normalizedJsonReporter` no longer takes `env`, `ci` or `unhandledErrors`: drop them; the reporters read the clock, the machine and `CI` themselves.
  - The built-in reporters of `provino/reporters` no longer take `report` (the policy slice) or the Jest-text hooks (`consoleTrace`, `failureText`, `fileNotes`, `snapshotSummary`, `closingLine`, `failureSummaryThreshold`, `seed`, `snapshotsAlways`, `summary`, `verbose`, `verboseRun`): drop them; the reporters use the neutral `report` slice.
  - `RunOptions.views` is removed from `run()`: name `['provino', { tree: true, map: true }]` in `reporters` (`--tree` and `--map` on the command line are unchanged).
  - `RunOptions.stdout` is a `NodeJS.WritableStream`, as `stderr` is: pass a stream, such as `process.stdout` or a `Writable`.
  
  Added, not breaking: `provino run` takes `--reporters` as `--reporter`, and `--updateTimings`, `--mergeReports` and `--blobDir` as the kebab-case flags.
- 542f3f4: Freeze `provino`'s root, config and environment entries and the Jest dialect's root entry ahead of 1.0. Breaking for 0.x users:
  
  - `ProvinoWorkerApiError` is removed. Every test-API export of `provino` (`describe`, `expect`, `fn` …) used where no worker installed the API now throws `ProvinoApiError` (exported from `provino` with `ProvinoApiErrorCode`), with the codes `PROVINO_NO_WORKER_API` and `PROVINO_NATIVE_ONLY`; the lazy exports (`lazy`, the shared examples) throw `LazyError` `LAZY_NO_RUNTIME` there, as before. Catch `ProvinoApiError` and read `code`.
  - `ProvinoApiError` takes `(code, message, options?)`, as every Provino error does. Construct it with the code first.
  - `WorkerApi` is removed. Type the globals with `SuiteApi`, `TestApi`, `FixtureTestApi`, `ProvinoExpect` and `ProvinoApi['beforeAll']` (all exported from `provino`).
  - `evaluatedLazies` is removed from `provino`: it took a run handle nothing public gives out. A reporter reads a failed test's lazy values from `TaskResult.lazies`.
  - `provino/config`: `ConfigError`, `ConfigErrorCode`, `ConfigIssue` and `formatConfigIssue` are removed; nothing public throws them (`provino run` and `run()` print a config error and exit 2). Read the exit code instead.
  - `provino/config`: `plugins`, `alsoServe`, `PluginRegistry` and `PluginKeys` are removed (a config that sets `plugins` or `alsoServe` still fails with a config error). Drop the keys.
  - `provino/config`: `IsolationTier` no longer has `'realm'`, and a `realm` tier, whether the config names it or the policy's default gives it, now fails as the config loads (exit 2) instead of in each worker. Use `'none'`, `'registry'` or `'process'`.
  - `provino/config`: `environment` is `BuiltinEnvironmentName` (`'node' | 'jsdom' | 'happy-dom'`), the only names a config resolves. Use one of the three.
  - A config function now gets `command: 'watch'` under `provino run --watch`, for the top-level config and every project's own config file (it was always `'run'`). Branch on it if your config should differ in watch mode.
  - `provino/environment` exports only `BuiltinEnvironmentName`, `EnvironmentOptionsMap`, `JsdomEnvironmentOptions` and `HappyDomEnvironmentOptions`: `nodeEnvironment`, `jsdomEnvironment`, `happyDomEnvironment` and the three environment errors (`NodeEnvironmentError`, `JsdomEnvironmentError`, `HappyDomEnvironmentError`, with their code types) are removed. Name an environment by its string in a config.
  - The `jsdom` option of `JsdomEnvironmentOptions` and the `settings` option of `HappyDomEnvironmentOptions` take JSON values only, as a config's `environmentOptions` always did. Pass JSON there.
  - `@provino/dialect-jest`'s root entry holds only `JestDialectOptions` and the registration that makes `dialect: 'jest'` type-check. `jestDialect`, `jestPolicy`, `jestExpectPolicy`, `jestHoistPolicy` and `jestMockPolicy` moved to `@provino/dialect-jest/internal/dialect`, which carries no semver promise. Name the dialect with `dialect: 'jest'` in a config instead of importing its value.

### Patch Changes

- 75d2f1a: Fill in the API documentation of the frozen surface: every exported declaration and member of `provino` and its subpaths now has a TSDoc comment, and each entry point has a package description. Types and behaviour are unchanged.
- 2158688: `provino jest` closes a test's passing-assertion count where Jest reads it, two microtask turns into `test_done`, and checks `expect.assertions(n)` and `expect.hasAssertions()` at that same point. An assertion a promise chain makes after the test's last function returned now counts in that test, and meets those checks, when it lands as soon as it does under Jest (up to about 14 hops after a sync body, more under an environment with `handleTestEvent`). The new `boundaryTurns.assertionCountRead` and `expect.endOfTestChecks` keys keep native and Vitest projects as they were.
- f447b25: Under `provino jest`, a project's own `testEnvironment` (a path under the root, in the config or in a `@jest-environment` docblock) is now loaded through the project's transform, as Jest loads it: the environment and the project files it requires may use TypeScript, Flow or JSX that only the transform handles. Before, it was imported as it is, so an environment that required such a file failed every test file of the project with a SyntaxError, even files whose docblock picked another environment. An environment from `node_modules`, or one written as an `.mjs` file, still loads as it is, so its stack frames are its own lines. Under `coverageProvider: 'v8'`, what the environment runs of a project file counts for no test, as under Jest. An environment's `prepare` gets a second argument, `EnvironmentPrepareContext`, whose `importProjectModule` does this.
- f27aa18: Under `provino jest`, a todo test inside a describe retried with `jest.retryTimes(n, { entireDescribe: true })` reaches a reporter's `onTestCaseResult` once for each describe attempt, as in Jest, and a skipped or todo test's `invocations` counts the attempts.
- 525ed98: `provino jest` prints an error's `cause` in a failure message only when it is a string or an error, as Jest does, at every step of a chain. A cause that is `null`, a number or a plain object no longer adds `[cause]: null` or `[cause]: [object Object]`.
- 7a10015: `provino jest` serves a file under any `__mocks__` directory below the project's roots as the manual mock of its path under `__mocks__`, as Jest's haste map does: a bare `require` of that name gets it with no `jest.mock` call (a subpath of a package that is not installed, a name an installed package has, a name beside a user module, a directory's `index`), `jest.unmock` gives the real module, and two files with one mock name print Jest's duplicate-mock warning. Before, only `<rootDir>/__mocks__` was looked at. As in Jest, a `__mocks__` file applies with no mock call only to a module run as CommonJS (an ES module's `import` gets the real package), and a manual mock that requires its own name gets the real package rather than itself.
- 764e6f6: Under `provino jest`, a workspace package's own files resolve by name as in Jest: every `package.json` with a `name` under `roots` (outside `node_modules`) is registered, and a `require('my-pkg/internal/file')` that normal resolution misses (the file is left out of the package's `exports`, or the package is not installed) is read from that package's directory. Before, such a require failed with "Cannot find module", and a setup file that made one failed every test file. A name two `package.json` files share prints Jest's haste collision warning and gets no fallback.
- 9f09d11: `provino jest` now applies the `automock` and `unmockedModulePathPatterns` config keys. With `automock: true`, every module a test file, a setup file or a `setupFilesAfterEnv` file requires is automocked unless it is unmocked, as in Jest, except Node built-ins; a module whose resolved path matches `unmockedModulePathPatterns` stays real. The "read but not applied" warnings for both keys are gone, except under `jest-light-runner`, which has no module registry to mock in and still warns.
- 088dffb: A Jest environment class (`jest-environment-jsdom`, `jest-fixed-jsdom`, a project's own) now runs a test file only in a vm context of its own, as Jest runs it, which is how `provino jest` runs every file. A `provino.config` with `dialect: 'jest'` that sets `isolation` to `none` or `registry` can no longer put one on the worker's global: a file with any `@jest-environment` docblock (`node` included, which resolves to `jest-environment-node`'s class) fails with `ORCH_BAD_ENVIRONMENT`, naming the file, the environment and the tier, and a project that names one at those tiers is refused when its config loads (`CONFIG_UNSUPPORTED`). A `runner: 'jest-light-runner'` project now ignores a `@jest-environment` docblock, as that runner does, so the file runs in the worker's Node global. `provino jest` on Jest's own runner, and native and Vitest projects, run as before.
  
  `@provino/env-shared` drops the `populateGlobal` options and the helpers only the removed Jest adapter path used (`selfReferences`, `selfReferenceAccessors`, `nodeInternalKeys`, `ownKeysOnly`, `replaceableAccessors`, `keepStatics`, `callerFileName`, `linkWindowImpl`, `linkWindowIdentity`).
- 59820bb: Under `provino jest`, the `expect` that `@jest/expect` and the globals serve now has `extractExpectedAssertionsErrors`, as Jest's does: it returns one entry for each `expect.assertions(n)` not met and each `expect.hasAssertions()` with none made, and resets the four assertion counters. A jest-circus adapter calls it at the end of a test, and without it the call threw `extractExpectedAssertionsErrors is not a function`.
- c38ab86: `provino jest` follows a project's `haste.defaultPlatform` and `haste.platforms` as Jest does: a specifier without an extension tries every module file extension with the default platform (`Button.ios.ts`), then with `native` when `platforms` lists it, then the plain file. A React Native preset's shim that re-exports its platform file (`Platform.js` requiring `./Platform`) now reaches `Platform.ios.js` instead of itself, and a package under `node_modules` that the transform takes follows the same order. A project without platforms resolves as before.
- e6d8b83: `provino jest` now honours a Jest config's `runner: 'jest-light-runner'` (and `'jest-light-runner/child-process'`): each test file is imported with Node's own `import()`, as that runner does, so packages resolve with Node's conditions and interop, a package's `"type"` decides its module format, an ES-only package with top-level await loads, test titles built from a function's source keep its text, and no test or hook times out, not even one given its own timeout (the global `jest` has no `setTimeout` there, as in that runner). Setup files run once per worker, a setup file whose default export is a function has it called, hooks a setup file registers are dropped, a snapshot serializer a setup file adds applies to every test file, and a setup file that throws fails its test file while the next file sets the worker up again, as that runner does; a watch run starts such a project's workers fresh (with `--detectOpenHandles` too; with `-i` the files run in Provino's own process, as that runner runs them in Jest's), and the shared-state warning of isolation `none` stays quiet for it. Any other custom `runner` now fails with an error that names it, for a project that runs (one left out by `--selectProjects` or `--ignoreProjects` is not checked, and `--listTests` lists its files), instead of being ignored, and the Jest config keys Provino reads but does not apply yet (`automock`, `resetModules`, `unmockedModulePathPatterns`, `errorOnDeprecated`, `sandboxInjectedGlobals`, `runtime`, a non-circus `testRunner`) now warn when a project sets them.
- 0414817: `provino jest` runs a `runner: 'jest-light-runner'` project closer to that runner. A test file's `process` is the worker's own, so an environment variable a test sets (an empty `FORCE_COLOR`) reaches Node's own colour detection. A `test.todo` runs as an empty test, with the `beforeEach` and `afterEach` hooks around it, and is reported passed. A `describe.skip` is one skipped result named after the describe, in `--json` and in the totals, however many tests it holds. And a test's console output and stream writes go straight to the process's stdout and stderr, with no console block from the reporter. Projects on Jest's own runner, and native and Vitest projects, are unchanged.
- c59f445: `provino jest` loads `jest-mock` from the project, as Jest does. It no longer serves a stand-in for it, so a project's own `jest-mock` package (or a workspace package of that name) is what a require or import gets, and `new ModuleMocker(…)` works. `@jest/globals`, `expect` and `@jest/expect` are still served.
- 54b91fe: Under `provino jest`, `require('./x.js')` loads `x.js` even where an `x.ts` sits beside it, and `.cjs` never finds a `.cts`, as Jest's resolver has no extension alias. The native runner keeps its `.js` to `.ts` lookup.
- 45149ce: `provino jest` on a window environment that hands the window Node's `Blob` and `FormData` (an environment that respects Node's globals) now gives Node's own code Node's `File`, as Jest does: a `Blob` appended to a `FormData` reads back as an instance of the test's `Blob`, and `Response.formData()` on a multipart body with a file part no longer throws. The test still sees the window's `File`.
- 5343a78: Under the Jest dialect, the Node `setImmediate` callbacks a test file leaves pending (the real timers a library takes from `node:timers`, such as a UI framework's `act`) now run before the file's globals are put back, so they find the globals its setup files set, as they do in Jest's test context. Native and Vitest runs are unchanged.
- dda2d14: Under `provino jest`, a project's own stack walk meets none of Provino's frames below its code, as it meets none of Jest's once it drops `node_modules/jest*`: a dev warning that appends the first frame it keeps ("called from …") no longer names a frame of the runner. That holds for a Provino installed from the registry, linked or vendored. The worker's `Error.stackTraceLimit` is 100, as Jest's is. Two new policy keys carry it, `ModulePolicy.stackRunnerFrames` and `OrchestratorPolicy.stackTraceLimit`; native and Vitest runs keep every frame and the process's own limit. An inline snapshot written through a custom matcher still lands where Jest writes it.
- 7b10df4: `provino jest`: a failed `toMatchSnapshot` prints the diff header with its change counts (`- Snapshot  - 1` / `+ Received  + 2`), and a multi-line string snapshot is diffed as lines, as Jest prints it. An object whose nesting changed is compared without indentation, an unchanged empty first or last line shows `↵`, and a date, function, regexp, Error or asymmetric matcher prints `Snapshot:` and `Received:` as two labelled lines.
- 60ccaed: Under `provino jest`, a snapshot of a test whose name holds a line break (`\n`, `\r\n` or `\r`, from a template literal, a `test.each` row or a hint) has the key Jest 30 writes, with each break escaped, so a `.snap` written by Jest is read as Jest reads it. Before, the key held the break as it was: every such snapshot in a Jest `.snap` was reported obsolete, and the test wrote a new one, or failed with "New snapshot was not written" under `--ci`. Reading a stored key back to its test's name, which decides whether a skipped test's snapshots are obsolete, is now Jest's too. A new policy key, `SnapshotPolicy.keyToTestName`, carries that reading beside `key`; native and Vitest `.snap` keys are unchanged.
- 84a4a4a: The snapshot state a Jest matcher reads from `expect.getState().snapshotState` now has jest-snapshot's `clear(test)`, which jest-circus 30.5 calls when it retries a describe block, so a project that runs jest-circus inside a test no longer fails with `snapshotState.clear is not a function`. A snapshot taken while the matcher state names a test as `currentTestIdentity` (as an inner jest-circus does) is recorded as that test's, and `clear(test)` takes it back as Jest does: the counts, the stored snapshot and the name's counter, so a retried inner test takes the same key again and passes under `--ci`.
- b34eee9: Under `provino jest`, the first line of an error's stack is `<name>: <message>`, as Jest writes it: `new Error('').stack` starts `Error: ` (it was `Error`), an error whose `name` was emptied reads `Error: <message>`, and Node's own coded errors no longer carry `[ERR_X]` after their name. A new policy key carries it, `ModulePolicy.stackHeader`; native and Vitest runs keep Node's header.
- 84a4a4a: At the realm tier `expect.stringMatching` now keeps its sample as the test file's own `RegExp`, so a diff that copies the matcher no longer fails with `Method RegExp.prototype.exec called on incompatible receiver`.
- 6149a00: Under `provino jest`, `test`, `it` and `describe` have the members Jest's have and no others: `only`, `skip`, `todo`, `concurrent`, `failing` and `each` in the combinations Jest defines. Before, they also had `fails`, `skipIf`, `runIf` and `for`, and each modifier gave the whole API again (`test.only.only.only…`), so a package that walks the members (a property-testing helper, say) never stopped and overflowed the stack.
  
  A bad argument to `test`, `describe`, `test.todo` or a hook now throws Jest's own error, and does so inside a running test too: a hook given something other than a function, a test or describe with no function or a non-function body, a name that isn't a string, number or named function, and a todo given more than a description. Before, inside a running test a test or describe call failed the test with "cannot be called inside a running test" before its arguments were checked, and the messages were worded differently.
- c334a43: Under `provino jest`, `jest.setTimeout(ms)` also writes `globalThis[Symbol.for('TEST_TIMEOUT_SYMBOL')]`, and each file's global carries jest-circus's state object under its own `JEST_STATE_SYMBOL` with `testTimeout` from the config, as Jest does. A library that reads the timeout from there (a property-testing integration) finds it instead of warning and keeping the default.
- f482712: A Jest project's jsdom file sees three more things as Jest's window does. `window.event` is jsdom's live getter again after a test assigns it and then puts back the descriptor it saved (React's development build does this around every event it dispatches), so a stale event no longer makes later updates discrete. `new MouseEvent('click', { view: window })` and the other UI events take the window as their view instead of throwing "member view is not of type Window". `AbortController` and `AbortSignal` are the window's own, so a signal with a listener equals a fresh one under `toEqual`, while Node's own code still reads Node's pair: in an environment that puts Node's `fetch` and `Request` on the window, a `Request`'s signal is Node's and another `Request` or `fetch` accepts it.
- 8cd99e6: `provino jest` hides Node's `setImmediate`, `clearImmediate` and `MessageChannel` from a jsdom file, as Jest's window has none of them, also in a callback jsdom calls (an event listener, a FileReader's `onload`, a `requestAnimationFrame` callback). A package that picks its scheduler as it loads (React's scheduler) now falls back to `setTimeout` as it does under Jest, which fixes `waitFor` and effect orderings that depended on the other choice. A `setImmediate` the test assigns is the test's, and jsdom's own code (its XMLHttpRequest) keeps Node's, wherever jsdom is installed. Provino's own code no longer reads them from the global, so the V8 code cache keeps writing under a window file.
- fd02c36: A Jest project's jsdom file sees `window`, `self`, `top` and `parent` as getters on the global, so `jest.spyOn(globalThis, 'window', 'get')` works (it failed with "Property `window` does not have access type get"). This matches older jest-environment-jsdom (jsdom 20, all four configurable). It is more permissive than Jest 30.5's jsdom for `window` and `top`, which are not configurable there: the getters stay configurable so each file's global is restored. `self` and `parent` get a setter that replaces the property where the window has one, as jsdom's do.
- 1ed4b05: `provino jest` sets `process.env.JEST_WORKER_ID` in every test file, as Jest does: `'1'` for a run in band, and for a pool the worker's number from 1 to the worker count, kept while the worker lives and taken again by the worker that replaces it. A project that detects a Jest host by this variable (a React Native styling library warns without it) no longer sees a missing one. `provino run` and the Vitest dialect set nothing.
- d642848: `provino jest` runs a project written for Jest 29 without edits: the matcher aliases Jest 30 removed (`toThrowError`, `toBeCalled`, `toBeCalledTimes`, `toBeCalledWith`, `lastCalledWith`, `nthCalledWith`, `toReturn`, `toReturnTimes`, `toReturnWith`, `lastReturnedWith`, `nthReturnedWith`) work as in Jest 29, with `.not`, `.resolves` and `.rejects`, and a snapshot file whose header has Jest 29's guide link (`https://goo.gl/fbAQLP`) is read instead of failing as outdated. A run that writes the file, or `-u`, writes the current header. Jest 30 itself refuses both.
- b37885d: Under `provino jest`, a jsdom file's global reads as the window: `globalThis.constructor.name` is `Window`, `Object.prototype.toString.call(globalThis)` is `[object Window]`, and pretty-format prints the window as `[Window]`, as in Jest. `globalThis instanceof Window` is still false.
- d941885: An assertion that lands after its test has ended (an unawaited `.resolves`/`.rejects` that settles later, or an assertion in a timer or callback the test left behind) now counts in the test running when it lands under `provino jest` and the Vitest dialect, as Jest 30.5.2 and Vitest 5.0.5 count it: that test's passing count, a failure held back for it (`expect.soft`, a matcher's `dontThrow()`), and `expect.assertions(n)`/`expect.hasAssertions()` called then all apply to it, and so does an assertion from a timer a `beforeAll`, a describe body or the module scope left. One that lands between tests reaches the next test to end under `provino jest`. With several concurrent tests running it stays in its own test, so concurrent tests never count each other's. A test's `onTestFinished` and `onTestFailed` callbacks are still its own: a soft failure there fails it. A native project keeps such an assertion out of every count. New: `ExpectPolicy.lateAssertionCounts` (`'drop' | 'running-test'`) in `@provino/types`; `Runtime.onAttemptEnd` in `@provino/core`; `StateSource.begin`, `end` and `live` and the `AttemptRun` type in `@provino/expect`.
- 729879e: A file that adds many tests while it runs (an environment's helpers registering tests from inside another test) no longer slows down with every test it adds. Tests added one after another reach the coordinator as one `tasks-added` event, and placing them costs what was added rather than a copy of the file's whole tree each time. A synthetic file of 1,000 describe blocks that each add 10 tests went from about 59 s to about 2.4 s on one machine.
- a07b4c7: A test or hook that a project's helper registers while another test runs, by pointing the runner state its environment keeps (`handleTestEvent`'s `state`) at a describe block that has not started, now joins that block and runs there, as in Jest; and a key an environment's `handleTestEvent` adds to its global reaches the test's global. Such a key follows the environment's global: a value the handler changes later (at every test, say) is the one the test reads, and a key it deletes is gone.
  
  Reporters get a new `tasks:added` event, which names the tests added to a file while it runs. Its third argument is the parents the new tests went under, each with its `children` ending with the new ids: a reporter that keeps the tree adds `event.tasks` and replaces each parent. A blob report is now format 2: `--merge-reports` refuses a format-1 blob from an earlier version with an error that names its format.
- f6b6be1: `provino jest` runs Jest's legacy fake timers. `legacyFakeTimers: true`, in the `fakeTimers` config (with or without `enableGlobally`) or in `jest.useFakeTimers({ legacyFakeTimers: true })`, installs Jest 30.5's legacy implementation: the timer functions are mock functions, `jest.runAllImmediates` runs the immediates, and the members legacy timers lack throw Jest's errors. With `resetMocks`, legacy timers enabled for every test are installed again after each reset, as Jest does, and `jest.setTimerTickMode` under them throws Jest's TypeError whatever it is given. The implementation loads only when a project asks for it. A file transformed while fake timers are installed no longer schedules a timer on them.
- 2d829fb: Under `provino jest`, a `moduleNameMapper` rule now reaches the requires of packages in `node_modules`, as in Jest. A package that requires a mapped name (a React mapped to another installed copy, say) gets the mapped copy from the first test file on, instead of the hoisted one Node would find, so it no longer mixes two copies of the module. A rule that maps a name to the file Node would load anyway changes nothing.
- f615f9d: Under `provino jest`, the package a `moduleNameMapper` rule maps to (a React mapped to another installed copy, say) is now evaluated again in every test file, as in Jest, along with its own files and a dependency only it uses. Before, it was loaded once per worker while the packages that require it were fresh in each file, so state a library kept on it (a context cached on React) leaked into the next file and could trigger warnings such as React's "multiple renderers" in a later file.
- baf03d3: Under `provino jest`, a `jest.mock` factory that asks for its own module (for example through `jest.requireActual` of a module that requires the mocked one) now runs again for the inner request, as in Jest, instead of failing with "The mock factory imports the module it mocks". The inner request gets what the require cycle gives (the actual module's partly loaded exports), the outer factory's value is the one later requires get, and a factory that asks for itself with no end overflows the stack as in Jest. Native projects keep the error.
- c1db1cb: `ModulePolicy.moduleRequire` makes a CommonJS module's `module.require` its own `require` ('own' for Jest and native projects, 'none' for Vitest), so a package that reads Node's timers through `module.require` no longer falls back to `MessageChannel` under `provino jest`.
- 7a2f2c4: A Jest environment class whose global is not its own window (a Node or edge class) is run as that global under `provino jest`, as in Jest: the test sees the names the class's global holds, its own values of names a DOM window also has (`navigator`, `Event`) included, and none of the window names it lacks. A class that holds a DOM window as a property (`this.global.window = new JSDOM().window`) is no longer run as a window: `window` stays that window, `document.defaultView` is the window, and the test's global keeps Node's `setImmediate` and `fetch`. A test on the project's Node environment now finds jest-environment-node's `globalsCleanup` mode under `Symbol.for('$jest-deletion-mode')` on its global; a file that picks another environment with a docblock does not.
- dbd0cfa: Under `provino jest`, each test and hook function is called synchronously inside a `new Promise` executor, as Jest calls it, so a stack the function captures has a `new Promise (<anonymous>)` frame below it, and a generator test's first step has a second one. A test that keeps only its own frames and frames with no file (a project's own stack filter, say) now sees the same frames as under Jest. How a call settles is unchanged. The `new Promise (<anonymous>)` and `Generator.next (<anonymous>)` frames stay out of the stacks `--detectOpenHandles` prints and out of the frames a failure shows, as Jest leaves them out.
- d4b4cc2: The node environment and the Jest environment adapter can now build a vm context of their own per file (the `context` realm), as jest-environment-node does. Nothing selects it yet: the Jest dialect's default tier is unchanged.
- 2e1736b: Under `provino jest`, `expect(error).toEqual(new Error('…'))` in a test file at the `realm` tier now compares equal when the two errors have the same message, whatever extra own properties one has, as in Jest. Provino failed it before.
- d4b4cc2: Under `provino jest`, a failed assertion's error is a `JestAssertionError`, as Jest's is, where it was a `MatcherResultError` (its `constructor.name`, which `console.log` of the error prints). In a file run at the `realm` tier, that error and its `matcherResult`, `expect`, `test`, `describe` and the rest of the test API, the asymmetric matchers and `expect.getState()` are the file's own built-ins' instances, so `error instanceof Error` and `expect instanceof Function` hold in the test as in Jest. Native and Vitest projects are unchanged.
- e9f7148: A Node immediate a `provino jest` file leaves pending now runs after its environment's teardown, as in Jest, instead of before it. The unused `perFileModules` field of the environment teardown report is gone.
- efa4b06: `provino jest` runs each test file in a vm context of its own, as jest-environment-node does, so a test's `require('vm')` is Node's own and code a project runs through `vm.runInThisContext` reaches the worker's main context. There is no opt-out: no Jest config key or flag selects another tier, and a project on jest-light-runner still runs at isolation `none`. Native and Vitest projects run as before. The `vmThisContext` key is removed from the `provino/node` module policy, since nothing builds an outer context any more. A custom Jest environment with no `getVmContext` fails only its own file, with Jest's text.
- d4b4cc2: The worker can run a file at the `realm` isolation tier: its modules, setup files and globals in the vm context its environment makes, with Istanbul's counters, the console, the stack depth and `import()` taken from that context, and a package `transformIgnorePatterns` leaves out run as written. A Jest environment class with no `getVmContext` names its own module in the error. The Jest dialect's default tier is unchanged.
- 5ff51fb: `require.resolve` of a builtin answers the name as written (`fs` stays `fs`, `node:fs` stays `node:fs`), as Node and Jest do. Under `provino jest`, `require('module')` is a class extending Node's `Module` whose `createRequire` loads through the test file's module registry (a module it loads is the one the file's own `require` gives, and a mock applies through it), and `require.resolve.paths` answers as Jest's does: `null` for a builtin, the file's directory for a relative name, else each directory up from the file's with each of `moduleDirectories`. A new `ModulePolicy.moduleBuiltin` key selects the class; native and Vitest projects keep Node's own `module`.
- 2b0dbcd: `jest.resetModules()` also does what Jest's runtime does after it resets the registry: it calls `mockClear` on every mock function that is an enumerable own value of the global (a legacy fake timer's timer functions among them), and drops the pending timers, intervals and immediates of the legacy fake timers. Modern fake timers keep their pending timers, as in Jest, and `jest.isolateModules` clears nothing.
- aace0bf: Under `provino jest`, `jest.resetModules()` now reaches packages in `node_modules`, as in Jest: after a reset, and inside `jest.isolateModules` and `jest.isolateModulesAsync`, a package a test file requires is evaluated again with fresh module state, along with its dependencies. Before, a reset emptied only the project's own modules, so a command-line package that registers its options on a shared default program failed on its second load with a "conflicting flag" error. Builtins and native addons stay shared, and a file that never resets pays nothing.
- 7869515: `provino jest`: a `jest.mock`, `jest.doMock` or `jest.unmock` of a bare name that has a `__mocks__` file now reaches every importer of that name, including a package whose own `require` resolves to another installed copy, as Jest keys such a call by the mock name and not by the file the caller resolves to. A name with no `__mocks__` file stays keyed by file. The new `module.rootMockKey` policy key keeps native and Vitest projects keyed by file.
- fab9643: Run a ts-jest project's TypeScript and JavaScript through Provino's own Oxc pipeline by default, so ts-jest and TypeScript are never loaded for it. The tsconfig options ts-jest would have used decide the output; a rule that needs ts-jest (Babel after TypeScript, AST transformers, another compiler, hooks, raw JSX, `esModuleInterop` off), and any one file Oxc can't reproduce (standard decorators, `export =` beside imports, merged namespaces, ambient const enums, decorator metadata over an imported enum or alias), still go to ts-jest, which loads once at the first such file. Type errors are no longer reported for the files Provino compiles. `"provino": { "tsJest": "run" }` in the nearest `package.json` keeps ts-jest for the whole project; any other value is a config error.
  
  Legacy decorators no longer import a helper package that no install holds: the helpers are written into the compiled file, for every project that uses `experimentalDecorators`.
- fce20e4: Under `provino jest`, a test file's `require('vm')` or `import … from 'node:vm'` now runs `vm.runInThisContext`, `Script#runInThisContext` and `vm.compileFunction` (without a `parsingContext`) in one context per worker that holds Node's globals, apart from the test's own global, as Jest runs them in its worker's main context. Before, they ran on the test's global, so code that ran `Object.assign(global, helpers)` there replaced the test's `it`, and a helper that called `it` then called itself until the stack overflowed. A value written there stays for the worker's later files, as in Jest. A `Script` made from the served `vm` is still a `vm.Script`. A `node_modules` package that Node loads itself still gets Node's own `vm`. Native and Vitest projects keep Node's `vm`.
- 99651f1: `provino jest` recognises Jest's own packages (`jest-runner`, `jest-circus`, `jest-environment-node`, `babel-jest`) when they are workspace packages whose real path has no `node_modules` in it. A path outside `node_modules` is matched by the `name` in its nearest `package.json`; a package with another name there is still refused.
- Updated dependencies [75d2f1a]
- Updated dependencies [c3a230c]
- Updated dependencies [8495983]
- Updated dependencies [542f3f4]
- Updated dependencies [2158688]
- Updated dependencies [6d0d01b]
- Updated dependencies [d6f000d]
- Updated dependencies [8e66090]
- Updated dependencies [b167971]
- Updated dependencies [0d9fc87]
- Updated dependencies [d4b4cc2]
- Updated dependencies [b299362]
- Updated dependencies [d9248b8]
- Updated dependencies [f447b25]
- Updated dependencies [f27aa18]
- Updated dependencies [a83116d]
- Updated dependencies [28f6ca2]
- Updated dependencies [017bf4a]
- Updated dependencies [525ed98]
- Updated dependencies [6188b70]
- Updated dependencies [7a10015]
- Updated dependencies [764e6f6]
- Updated dependencies [7c79824]
- Updated dependencies [9f09d11]
- Updated dependencies [088dffb]
- Updated dependencies [59820bb]
- Updated dependencies [c38ab86]
- Updated dependencies [e6d8b83]
- Updated dependencies [0414817]
- Updated dependencies [c59f445]
- Updated dependencies [54b91fe]
- Updated dependencies [45149ce]
- Updated dependencies [5343a78]
- Updated dependencies [dda2d14]
- Updated dependencies [7b10df4]
- Updated dependencies [60ccaed]
- Updated dependencies [84a4a4a]
- Updated dependencies [b34eee9]
- Updated dependencies [6149a00]
- Updated dependencies [c334a43]
- Updated dependencies [f482712]
- Updated dependencies [8cd99e6]
- Updated dependencies [fd02c36]
- Updated dependencies [1ed4b05]
- Updated dependencies [d642848]
- Updated dependencies [324fbca]
- Updated dependencies [b37885d]
- Updated dependencies [d941885]
- Updated dependencies [729879e]
- Updated dependencies [a07b4c7]
- Updated dependencies [f6b6be1]
- Updated dependencies [2d829fb]
- Updated dependencies [f615f9d]
- Updated dependencies [baf03d3]
- Updated dependencies [40e2b69]
- Updated dependencies [c1db1cb]
- Updated dependencies [f5fc4a1]
- Updated dependencies [a811ff7]
- Updated dependencies [d7cbb59]
- Updated dependencies [7a2f2c4]
- Updated dependencies [7ffaa5e]
- Updated dependencies [79e68c8]
- Updated dependencies [dbd0cfa]
- Updated dependencies
- Updated dependencies [90dd521]
- Updated dependencies [d4b4cc2]
- Updated dependencies [2e1736b]
- Updated dependencies [d4b4cc2]
- Updated dependencies [111164d]
- Updated dependencies [0104a9b]
- Updated dependencies [e9f7148]
- Updated dependencies [efa4b06]
- Updated dependencies [d4b4cc2]
- Updated dependencies [f2d2716]
- Updated dependencies [d67cc33]
- Updated dependencies [5ff51fb]
- Updated dependencies [c2d6f4f]
- Updated dependencies [2b0dbcd]
- Updated dependencies [aace0bf]
- Updated dependencies [f60d7e3]
- Updated dependencies [7869515]
- Updated dependencies [471bfef]
- Updated dependencies [902c60b]
- Updated dependencies [c5cebc5]
- Updated dependencies [3cafc58]
- Updated dependencies [d960092]
- Updated dependencies [7d72050]
- Updated dependencies [6890dab]
- Updated dependencies [fd5e7d0]
- Updated dependencies [32cbe7c]
- Updated dependencies [3711e5d]
- Updated dependencies [fc01ea3]
- Updated dependencies [fab9643]
- Updated dependencies [a06ba3c]
- Updated dependencies [e07ddb8]
- Updated dependencies [fce20e4]
- Updated dependencies [347b726]
- Updated dependencies [cb2bef0]
- Updated dependencies [99651f1]
  - provino@1.0.0-rc.0

## 0.1.0

### Minor Changes

- e3cac0e: The dialects are add-on installs. `provino` no longer bundles `@provino/dialect-jest` or `@provino/dialect-vitest`, nor their Jest, Babel and Chai packages: install `@provino/dialect-jest` beside `provino`, at `provino`'s own version, to run `provino jest` (`pnpm add -D @provino/dialect-jest@<the provino version>`), and `@provino/dialect-vitest` for `provino vitest`. Without the add-on, or with one of another version, the command prints that install line, the version filled in, and exits 1 (`PROVINO_DIALECT_NOT_INSTALLED`, `PROVINO_DIALECT_VERSION_MISMATCH`); an add-on that runs on another copy of `provino` than the one running (a global install, `pnpm dlx`) is refused the same way, naming both (`PROVINO_DIALECT_OTHER_PROVINO`). The add-on is resolved from the project's own install, from the config's directory. `ConfigError` gains `subject`: the dialect or top-level key it refused. Each dialect names `provino` as a peer and runs on its engine through `provino/internal/*` subpaths, which are internal and promise no semver. A project that uses only `provino.config` installs nothing from Jest or Vitest.
- 73dbb1b: `provino jest` runs the changed-file flags: `-o`/`--onlyChanged`, `--changedSince`, `--lastCommit`, `--changedFilesWithAncestor`, `--findRelatedTests` and `--onlyFailures`/`-f`, which were refused. They select the files Jest 30.5.2 selects (git, hg and Sapling, Jest's own commands; the dependency graph by haste's extractor; the failed files from the results history), for a run and for `--listTests`, with Jest's no-tests texts and exit codes. A project's own `dependencyExtractor` is applied, with haste's extractor as its fallback; `DependencyExtractor`'s `fallback` returns a `Set<string>`, as jest-haste-map's does, so an extractor may add to it.
  
  `@provino/dialect-jest/affected` now holds the working provider (`jestChangedFiles`) and extractor (`jestDependencyExtractor`), and `@provino/dialect-jest/node` gains `jestChangedNoTestsMessage`, `jestChangedFilesErrorText` and `JEST_NO_SCM_TEXT`.
- 983f094: Contracts for changed-file and affected-test selection (the groundwork for `--onlyChanged`, `--findRelatedTests` and `--watch` under `provino jest`; nothing selects by them yet). `@provino/types` gains `ChangedFiles`, `ChangedFilesOptions`, `ChangedFilesProvider`, `DependencyExtractor`, `DependencyExtractorFactory` and `AffectedSelection`; `OrchestratorPolicy` gains `changedFiles` and `affected` (`extractor`, `mockEdges`, `invalidateAll`, `graph`); `FileJob` gains `staleModules`; `Loader` gains `dropRecords`; `NeutralProject` gains `watch` and `affected`. `@provino/dialect-jest` adds the `@provino/dialect-jest/affected` entry, whose `jestChangedFiles` and `jestDependencyExtractor` throw `ORCH_NOT_IMPLEMENTED` until they are built.
- 7c3711a: `provino jest` resolves the imports of a test file Jest runs as CommonJS with Jest's CommonJS conditions, as jest-runtime does: an `import` that the project's transform would turn into `require` takes a dual package's `require` entry, not its `import` one, in the test file and in every module it loads. A file Jest runs as an ES module (`.mjs`, a `"type": "module"` package's `.js`, or an extension in `extensionsToTreatAsEsm`, with Node's `--experimental-vm-modules`) keeps the `import` entry. `@testing-library/jest-dom/jest-globals` now loads its CommonJS build beside `@jest/globals`. A package with only an `import` entry is not found from a file Jest runs as CommonJS, as in Jest, so a virtual `jest.mock` of it serves the import. Other dialects resolve each edge as it is written.
  
  `provino`'s `exports` give every subpath a `default` condition naming its `import` file, so `require('provino')` (and a test file Jest runs as CommonJS that imports it) loads the ES module through Node's `require(esm)`.
  
  A dual package's `module-sync` entry is taken as Jest takes it: by every edge of a file Jest runs as an ES module, and by a file Jest runs as CommonJS only when Node evaluates ES modules synchronously (24.9 and later, under `--experimental-vm-modules`); a `jest.mock` of such a package resolves to the same file.
  
  `@provino/types`: `ModulePolicy.edgeResolveKind`, `ModulePolicy.moduleSyncCondition`, `LoaderOptions.esmExtensions`, `SerializedLoaderConfig.esmExtensions` and `NeutralResolution.esmExtensions`.
- 26ed357: Coverage for `provino jest`. `--coverage`, `--collectCoverage` and the `collectCoverage` key collect coverage and write Jest's reports (`coverageReporters`, `coverageDirectory`, `collectCoverageFrom` with the files no test loaded at zero, `coveragePathIgnorePatterns`, `forceCoverageMatch`), with the text reports on stdout as Jest prints them. Both providers work: `coverageProvider: 'babel'` (Istanbul) and `'v8'`. `coverageThreshold` is checked as Jest checks it, and a miss prints Jest's `Jest: …` lines and exits 1. Workers and shards merge into one report, and `--json`'s results carry `coverageMap`.
  
  `RunSummary.coverage` holds a run's merged coverage, moved back to the sources, and `CoverageSummary.untestedFailures` the files no test loaded whose coverage could not be made. The Jest dialect's `/node` entry adds `jestCoverageFilter`, `jestCoverageOptions` and `jestCoverageTexts`, and `AggregatedResult.coverageMap`.
- 26ed357: Coverage under `provino jest` follows Jest 30.5.2 more closely. With Jest's default babel-jest transform, only the files under the process's working directory are instrumented, as babel-jest's `cwd` does (`cd packages/a && jest` with `rootDir: '../..'`). Every coverage entry carries Istanbul's own `_coverageSchema`, the value Jest writes. A source that is not on disk but whose source map carries its text is shown in the reports from that text. A run without coverage loads none of the coverage code.
  
  `SerializedCoverageConfig.instrumentRoot` is the root Istanbul instruments within when it is not `projectRoot`, `CoverageSummary.sources` holds the text of sources not on disk, and `jestCoverageFilter` takes `{ babelInstruments }`.
- ddb10bf: Coverage groundwork for `provino jest`: `@provino/types` gains `IstanbulFileCoverageData`, `SerializedCoverageConfig`, `RunCoverageOptions`, `CoverageThresholdGroup`, `CompiledModuleInfo`, `CoverageSummary.map`, `SerializedProjectConfig.coverage` and `NeutralProject.coverage`; the `coverage` worker event's `fileId` may be `null`; and the `coverage` policy slice gains `v8Conversion`, `v8HitCounts`, `istanbulVariable` and `thresholdMessages` (Jest's texts and values in `@provino/dialect-jest`). The transform pipeline takes an `instrumenter`. Nothing collects coverage yet.
- 1562aa0: `coverageThreshold` for `provino jest`. A run that collects coverage checks the global, path and glob groups as Jest does (a glob group file by file, negative thresholds as a cap on the uncovered count, a group no file matched as not found), prints Jest's `Jest: ...` lines on stderr after the reports and exits 1 when one is missed, with `success: false` in `--json`. The config key no longer warns that it is read but not applied.
- 646c3e3: `coverageProvider: 'v8'` now counts a CommonJS module as Jest does: the vm script and the wrapper the loader compiles the module in count nowhere but as the module's own function, at any worker count. A file that ends in types has a statement on each of their lines, as Jest's documented `babel-jest` with `@babel/preset-typescript` reports it. The new policy key `coverage.v8Hashbang` (Jest: `removed`) reproduces Jest's offsets for a module that starts with a hashbang. A module's code and map cross from the workers once per run: `WorkerInit.coverageModules` names what the coordinator already holds, and a worker sends those as an `ExecutedModuleRef`.
- 646c3e3: Jest's `v8` coverage provider for `provino jest`. `coverageProvider: 'v8'` collects V8's coverage in each worker and converts it as Jest 30.5's v8 provider does (`v8-to-istanbul`, with `@bcoe/v8-coverage`'s merge of every worker's take), so the reports, `coverage-summary.json` and the text report carry Jest's numbers; a file no test loaded is reported at zero over its whole size, as Jest does. `ExecutedModuleInfo` carries the transformed `code` V8 counted and the `map` back to the source, which the coordinator converts from.
- 475232b: The first built packages: each ships ESM and declarations in `dist`, and its API is reported in `etc/` and checked by `pnpm hygiene`. `provino` gains the `.`, `/globals`, `/config`, `/reporters`, `/environment` and `/jest` entry points beside `/node`, and a `--version` flag.
- 209f097: `provino jest` prints the `github-actions` reporter's result tree with `silent: false` (B23d A4), in the run's own colours. `TextStyle` gains `inverse`, which chalk's `inverse` is, and `provino/reporters`' `createStyle` provides it.
- 3872fb2: `provino jest` runs the project's `globalSetup` and `globalTeardown` in the coordinator, as Jest does: once per distinct path, in the order Jest's sequenced list reaches the projects, then the root config's own hooks (Jest's `globalConfig.globalSetup`, with `projects`), with `(globalConfig, projectConfig)`, through the project's transform (a TypeScript file, or one babel-jest or ts-jest handles). `globalConfig.testPathPatterns` is the `TestPathPatterns` object Jest 30 passes. A hook that throws ends the run with Jest's text, class and exit code, and a thrown value that is no Error is printed as pretty-format prints it. Ctrl+C or SIGTERM stops waiting for a hook that hangs, and the second Ctrl+C does not wait for a teardown. `OrchestratorPolicy.globalSetup` gains `teardownOrder` and `failure` (a behaviour, type `GlobalSetupFailure`: `(thrown, { hook, path }) => Error`; Jest's rewrites the thrown error's message in place and keeps its class, `@provino/dialect-jest/global-setup` exports it as `globalSetupFailure` and `@provino/policy` has the neutral one), `NeutralProject` gains `globalSetupArgs` (`GlobalSetupArgs`: the reader's own `globalConfig` and `projectConfig` objects, which never cross to a worker and are not JSON), `@provino/dialect-jest/node` exports `jestRunGlobalHooks`, and each file now sends one `deps` event with the modules it loaded, as `WorkerEvent`'s `{ added, ids }`: a worker names each module path once and sends its number after that.
- 14850e9: `provino jest` writes inline snapshots as Jest 30.5.2 does: a new one, or one that differs under `-u`, goes into the test file once the file ends, the call reprinted with Babel's generator exactly as jest-snapshot does (Babel is loaded only when a snapshot is written, from the project's install first, then Provino's pinned copy), and the file formatted with the project's Prettier 3 when it has one (Prettier 2 writes unformatted, with a warning). Jest's errors are kept: one call reached twice fails its file, and a file that fails that way counts none of its tests. A project's `snapshotResolver` is applied, loaded through each test file's registry, with Jest's texts for a resolver that lacks a member or doesn't invert itself. After a run, the snapshot files no test file has are reported (and removed under `-u`) in the Snapshot Summary, as Jest's `cleanup` does, through a custom resolver's inverse too. `SnapshotPolicy` gains `inline.writer`, `inline.prettierPath`, `resolverFactory` and `obsoleteFiles`; `SnapshotFileReport` gains `inline` (`InlineSnapshotEdit[]`); `SnapshotMessages` gains the optional `noInlineFrame` (the dialect's own error for an inline snapshot whose call has no frame to write at; Jest's is its plain `Error`); `SnapshotRunSummary` gains `filesRemovedList`; `FileResult` gains `resultsDiscarded`; `SerializedProjectConfig` and `NeutralProject` gain `snapshotResolver`. New types: `InlineSnapshotEdit`, `InlineSnapshotWriter`, `InlineSnapshotWriterFactory`, `InlineSnapshotWriteOptions`, `SnapshotResolver`, `SnapshotResolverFactory`. `@provino/dialect-jest/inline-snapshots` exports `jestInlineSnapshotWriter`, and `@provino/dialect-jest/runtime` exports `jestSnapshotResolver`.
- 493ebff: A custom Jest environment's `handleTestEvent` is called (T8.5): the file's run reports jest-circus's events, in circus's order and with its fields, to the environment (`setup`, the definition events, `run_start`, `run_describe_start`, `test_start`, the hooks, `test_fn_*`, `test_done`, `test_retry`, `describe_retry`, `concurrent_tests_*`, `run_finish`, `teardown`), awaited as circus awaits them. `@provino/types` gains `LifecycleEvent`, `LifecycleHookKind`, `LifecycleHookRef`, `LifecycleListener`, `LifecycleMode` and `LifecycleRef`, and `EnvironmentInstance.onTestEvent` now takes a `LifecycleEvent`; a run whose environment has no handler pays nothing. The `jest-environment` adapter passes the environment class Jest's `globalConfig`.
- 929e910: `provino jest` runs in band as Jest does, and takes `--filter`, `--projects` and `--debug` (T9.9). `-i`, one file, one worker, or up to 20 files that ran under a second last time (and no `workerIdleMemoryLimit`) run the files in the bin's own process, with a test's `console` still buffered per file, so a test sees what the global setup put on `globalThis`. The `orchestrator` policy slice's `runInBand: { auto }` becomes `inBand: { single, fastFileCount, slowMs }` (Jest `{ true, 20, 1000 }`; Vitest and neutral `{ false, 0, 0 }`), and `WorkerInit` gains `captureConsole`. `--filter` loads a module that returns `{ filtered }` per project (with Jest's `setup`, `--skipFilter` and its errors), `--projects` reads the configs of the paths it lists, and `--debug` prints `{ configs, globalConfig, version }` before the run. `@provino/dialect-jest/node` gains `loadJestFilter` and `jestDebugText`. `RunInfo` gains `inBand`, which `createJestReporterHost` reads for `showStatus` when it is given none. A file's path in `provino jest`'s output is relative to the working directory, as in Jest, also when the config's `rootDir` is another directory. `provino run --detectOpenHandles` (in band) now captures a test's `console` and hands it to the reporters, where it used to go straight to stdout.
- 09fc2b2: `provino jest --json` writes Jest's results: `--json` prints them on stdout (or to `--outputFile`, saying `Test results written to: <path>`), `--useStderr` sends the rest of the output to stderr, `--testLocationInResults` adds each test's `location`, and a `testResultsProcessor` receives Jest's `AggregatedResult` and its return value is what is written and decides the exit code. `@provino/dialect-jest` gains the `./results` entry (Jest 30.5's result shapes and the collector that builds them from a run's events), and `@provino/types` gains `SerializedError.details`, `FileResult.snapshot` and `FileInfo.projectIndex`.
  
  `provino jest --collectTests` discovers and reports every test without running a hook or a body: the tree on stdout, or Jest's JSON with `--json` (each test `passed` with `wouldRun`, `pending` or `todo`), and `No tests found.` when nothing matches. `@provino/types` gains `FileJob.collectOnly`; `@provino/dialect-jest/node` gains `jestCollectedText`.
- a43cb01: `provino jest --randomize` and `--seed` (T5.13): each file's suites are shuffled with jest-circus's own generator (pure-rand's xoroshiro128+ and Fisher-Yates), so a seed gives the order Jest gives, and the results and the verbose list show the tests in that order. The `core` slice gains `shuffle` (`ShuffleFactory`; `null` cannot shuffle, Jest's is `jestShuffle` from `@provino/dialect-jest/runtime`), `SerializedProjectConfig` and `NeutralProject` gain `randomize`, and `TaskResult` and `FileResult` gain `childOrder`, the order a shuffled suite ran its children in.
  
  `jest.retryTimes(n, { entireDescribe: true })` (T5.10): a describe block, or the whole file when called at its top level, runs again, hooks and every test below, while a test in it fails; the last attempt stands, with the dropped attempts' errors kept under `logErrorsBeforeRetry`. `GlobalsHost` gains `setDescribeRetry`, and `DescribeRetry` and `DescribeRetryResult` are exported.
  
  A dropped describe attempt is reported as Jest reports it: each test in it has a `test-attempt-end` with `willRetry: true`, which now carries the attempt's own `assertions` and `passingAssertions` (`RuntimeEvent`), so a Jest reporter's `onTestCaseResult` hears every attempt with its status and passing assertions, and the result of the attempt that stood carries that attempt's counts. Blocks that run side by side keep their attempts apart, an error a test had before the attempt (a parent `beforeAll`'s) no longer retries the block, an error charged late to an ended test retries it as jest-circus does, and a fractional `--seed` is taken as Jest takes it.
- f7a629d: `provino jest` runs Jest reporters: `--reporters` and the `reporters` config key take `default`, `agent`, `summary` (with `summaryThreshold`), `github-actions` and any module that exports a Jest reporter class, which is constructed and called as Jest calls it (`onRunStart`, `onTestFileStart`, `onTestCaseStart`, `onTestCaseResult`, `onTestFileResult`, `onRunComplete`, `getLastError`). A failed file prints Jest's own failure text and code frame, with Provino's frames hidden, and a console call under Jest keeps its call site (`at Object.log (file.test.ts:4:11)`). `provino run --reporter summary` prints the totals alone. `@provino/types` gains `TextStyle` and the policy key `orchestrator.consoleOrigin` (`stack` for Jest); `@provino/dialect-jest/node` gains `jestReporterPlan`, `loadJestReporters` and `createJestReporterHost`.
- f7a629d: `provino jest` prints Jest's closing line (`Ran all test suites ...`), the Snapshot Summary and the per-file snapshot lines. The text reporters take a `fileNotes` option.
- f7a629d: `provino jest` runs the third-party reporters real projects name (jest-junit, jest-silent-reporter, jest-html-reporters, vscode-jest's reporter, `testResultsProcessor: jest-sonar-reporter`) with Jest's text on 20 files. Jest's own `github-actions` reporter is the one `provino jest` runs, a console entry's call site renders through `jest-message-util` (a code frame for `warn` and `error`), `failureDetails[i]` has the `message`, `stack` and `name` a reporter reads, and a failing frame is named as Jest names it (`at Object.toBe`): `ModulePolicy.stackFrameNames`, and `jestConsoleTrace` in `@provino/dialect-jest/node`. The text reporters take a `consoleTrace` option.
- 2b12e4a: `provino jest --watch` gains Jest 30.5.2's `u` key (a run that updates the failing snapshots), the `i` key's interactive failed-test and snapshot modes, and third-party `watchPlugins` (jest-watch-typeahead among them), which were refused: each plugin is loaded and built as Jest builds it, hears `onFileChange`, `shouldRunTestSuite` and `onTestRunComplete`, and a plugin that fails to load or takes a key another plugin or Jest holds ends watch mode before any run with Jest's text and exit 1.
  
  `@provino/dialect-jest/node` gains the two interactive modes, the plugin host (`loadJestWatchPlugin`, `checkJestWatchPluginConflicts`, `JestWatchPluginError`), and `JestWatchHost.listTests` and `cwd`; `jestUpdateSnapshotsPlugin` takes no argument.
- a602762: `provino jest --watch` and `--watchAll` run Jest 30.5.2's watch mode, which was refused: the first run at once, a run after each change on one warm pool, and the keys `a`, `f`, `o`, `p`, `t`, `q`, `w`, `c`, Enter, Esc, Ctrl+C and Ctrl+D with Jest's usage text, pattern prompts and closing lines. `--watch` outside a repository says so and exits 1, as Jest does. A change saved while a run is going starts one more run when it ends (Jest drops it). The `u` and `i` keys, third-party `watchPlugins`, and `--coverage`, `--collectTests` and `--detectOpenHandles` in watch mode are not built yet, and say so.
  
  `@provino/dialect-jest/node` gains the watch driver (`startJestWatch` over a `JestWatchHost`) and its parts, and `OrchestratorPolicy.watch` gains `interruptedFiles` (`report`, or Jest's `drop`: what an interrupted watch run reports of the files it killed).
- 7f05c04: The `provino` reporter, Provino's own live output, is what an interactive terminal gets when no reporter is named, under `provino run` and `provino jest`: a terminal that is not CI, not an agent's and not `TERM=dumb`, outside watch mode and without `--verbose`. Pipes, CI, agents, editors, watch mode, `--verbose` and any named reporter keep Jest's text. `ReporterChoice` gains `'provino'` and `['provino', { tree?, map? }]` (the views come later) and the reserved `'html'` and `['html', { outputFile? }]` (a usage error until the HTML report is built). `RunOptions.emoji: false` and `--no-emoji` (also taken by `provino jest`, before Jest's parser) give plain symbols. The reporter's code is its own chunk of the bundle, loaded only when it is chosen. The cursor it hides is shown again on `exit`, so a `process.exit` (`--forceExit`, a second signal) leaves the terminal as it was.
  
  `@provino/dialect-jest`: the config reader takes `hostReporters` (`NormalizeOptions`), names it keeps bare in `reporters` and `--reporters` instead of resolving them as modules, and `jestReporterPlan` takes them as `{ hostReporters }` and plans each as a `host` step (`JestReporterStep`). A path such as `./provino` is still a module.
  
  `@provino/reporters`: the `provino` reporter keeps a file's counts when the next file starts on the same worker before it has ended, as a run in band does.
  
  The `provino` reporter's own layout carries what the flags ask for: the seed (`--showSeed`, `--randomize`) and every snapshot outcome (failed, written, updated, obsolete, obsolete or removed files) in the end card, with the command that updates them, each file's snapshot outcome under its line, and its heap after its time (`--logHeapUsage`). One rule chooses it under both commands, Jest's single-file rule included: a run of one file that rule lists keeps the listing. While it draws, the process's own writes to a terminal stdout or stderr (`--pool inline`, in band) go above the footer; its terminal is put back on a throw, before a global-setup failure is printed, and on a signal nothing else handles, which is then raised again.
- d464f91: `provino jest` evaluates a package in `node_modules` again in each test file when, as it first loads in a worker, it reads a per-file global: a test hook, `jest` or `expect`, or a global the environment installed (`document`, `window`, …), as Jest evaluates node_modules per file. React Testing Library's `afterEach(cleanup)` and `screen`, `@testing-library/jest-dom`'s `expect.extend`, jest-canvas-mock, jest-styled-components, jest-extended and jest-fetch-mock now work in every file of a worker, not only the first. What a worker learns is kept in the results cache, so the next run evaluates those packages per file from its first file. A package whose own code requires `@jest/globals` (jest-mock-extended) gets Provino's module, not the real one that refuses to load. Other dialects keep one evaluation per worker.
  
  `@provino/types`: `ModulePolicy.reevaluateHookingExternals`, `Loader.watchExternalLoads`, `takeLearnedExternals` and `reevaluateExternals`, `ExternalLoadWatcher`, `SerializedLoaderConfig.reevaluate` and `fileDone.reevaluated`; `EnvironmentInstance.globalReads` and `GlobalReadWatch` (an environment's populated accessors report reads, so the worker's watch redefines none of them); `SerializedError.enumerableFields` (which of `name`, `message` and `stack` the thrown value had as its own enumerable fields, for `--json`'s `failureDetails`).
- a56ca80: `provino jest` applies `--showSeed`, `--logHeapUsage`, `--notify`, `--notifyMode` and `--detectLeaks` (and the config keys of the same names; `detectLeaks` is a project key, as in Jest); none is refused or warned about any more. The summary has a `Seed:` line before `Test Suites:` when the seed is shown (`--randomize` shows it too), a file's header ends ` (<n> MB heap size)` under `--logHeapUsage`, and `--notify` calls `node-notifier` as Jest's `NotifyReporter` does, found in the project and then in its `@jest/reporters` install (Provino has no dependency on it; without it the run ends with Jest's message and exit 1). `--detectLeaks` checks, after each file's teardown, that nothing still reaches its registry or environment, and fails a file that is held with Jest's text; a project that asks for it under isolation `none` is refused with `ORCH_BAD_OPTION`.
  
  `FileJob` gains `detectLeaks` and `logHeapUsage`, `FileResult` gains `leaks` and `heapUsedBytes`, the worker's `fileDone` gains `leaks` and `heapUsedBytes`, `FileRegistry` gains the optional `leakTargets()`, and the dialect exports `createNotifyReporter`, `loadJestNotifier` (which returns `{ notifier, icon }`), `JestNotifierMissingError` and `LEAK_MESSAGE`; `RunProjectOptions.detectLeaks` is a predicate over the projects. The text reporters' options gain `seed`.
- 3872fb2: `jest.retryTimes` runs: a failed test is retried after the rest of its describe (or at once with `retryImmediately`), as Jest does, with `waitBeforeRetry` and `logErrorsBeforeRetry`. `GlobalsHost` gains `setDefaultRetry`, and `@provino/types` the `DefaultRetry` it takes. `entireDescribe` is still refused by name. A test that already failed before it ran (a `beforeAll` error) is never retried, as Jest's. A test's `retry` option is checked when it is registered (`CORE_INVALID_ARGUMENT`), and a `g` or `y` RegExp `condition` is tested from the start each time. `CorePolicy.retry` gains `functionCondition` (`call` or `ignore-warn`) and `functionConditionWarning` (the text it warns with): Vitest's dialect keeps Vitest's outcome, a function `condition` never called, and warns once a file. `DefaultRetry` is `{ count, delay, timing?, keepEarlierErrors? }`, in the policy's words: a key it leaves out is the policy's (`retry.timing`, `retry.keepEarlierErrors`).
- 6186141: `--shard=i/n` and the timings file (T9.6). `provino jest --shard` runs the files Jest runs for each shard (Jest's sha1 split, recorded from Jest 30.5.2), and `provino run --shard` splits the path-sorted files by count. With a `provino.timings.json` (`{ "version": 1, "files": { "<path>": <ms> } }`, Bun's shape; `--timings <file>` names another) every dialect cuts contiguous runs of the path-sorted files by predicted time, a file with no time counting as the median. `--update-timings` writes each file that ran, with its time, into the file and keeps every other entry, so shards merge; `provino jest` takes `--update-timings` and `--timings` too. `RunOptions` gains `shard`, `timingsFile` and `updateTimings`; `OrchestratorPolicy.shard.fallback` is now `'sha1-slice' | 'path-slice'` (Jest and Vitest `sha1-slice`, neutral `path-slice`). The results cache's record (`FileHistory`) has room for an inputs hash, a learned tier and a coverage map, and its file version is 3.
  
  Isolation tiers (T2.11). A test file's tier is the project's, raised (never lowered) by its `@provino-isolate <none|registry|realm|process>` docblock pragma or a tier learned from an earlier run; a value that is no tier is a warning. `Loader.tierFor(testFile, sources)` takes `TierSources` and returns a `TierChoice` (the old three-argument form is gone), `WorkerKey` gains `isolation`, and a `process`-tier file runs in a worker of its own.
  
  The `provino` bin turns on Node's compile cache in `node_modules/.cache/provino/compile` (workers inherit `NODE_COMPILE_CACHE`), except under coverage.
- fe9ad4f: jest-image-snapshot runs under `provino jest`. Its `toMatchImageSnapshot` finds `this.snapshotState` as jest-snapshot 30.5's `SnapshotState`: the live `_counters` map it shares with `toMatchSnapshot`, `_updateSnapshot`, and the `added`, `matched`, `unmatched` and `updated` counts it writes back, which the totals and the Snapshot Summary now count. New images, matches, mismatches with their diff, `-u`, `--ci` and `jest.retryTimes` give what Jest 30.5.2 gives: `jest.retryTimes(n)` now also leaves jest-runtime's `Symbol.for('RETRY_TIMES')` globals (and the three options beside it) on the file's global, which the matcher reads, and a retry keeps what the matcher wrote, as Jest's does.
  
  The `snapshot` policy slice gains `contextView` (`Behaviour<SnapshotViewFactory> | null`): what a matcher sees as `this.snapshotState`. `null` (the neutral and Vitest value) is the file's state itself; the Jest dialect's is `@provino/dialect-jest/runtime`'s `jestSnapshotStateView` (with its `JestSnapshotStateView` type). `@provino/types` adds `SnapshotViewSource` (what a view is built over) and `SnapshotViewFactory`.
- a2764b2: A custom matcher that calls jest-snapshot's own matchers with its `this`, as Jest documents (`toMatchSnapshot.call(this, received, hint)`, `toMatchInlineSnapshot`, `toThrowErrorMatchingSnapshot`), runs under `provino jest`. `this.snapshotState` now carries every public member of jest-snapshot 30.5's `SnapshotState` a matcher can use: `match` (Jest's arguments and result), `fail`, `expand`, `snapshotFormat`, `snapshotPath`, `markSnapshotsAsCheckedForTest`, `getUncheckedCount` and `getUncheckedKeys`, beside the fields jest-image-snapshot reads. Before, such a matcher threw `TypeError: snapshotState.match is not a function`. An inline snapshot it takes is written at the custom matcher's call. `@provino/types` adds `SnapshotViewMatchOptions` and `SnapshotViewMatchResult`, and `SnapshotViewSource` gains the members the view is built over; `@provino/dialect-jest/runtime` adds `JestSnapshotMatchOptions`; its `match` returns `SnapshotViewMatchResult`. A snapshot taken through `match` or `fail` belongs to the running test attempt, so `jest.retryTimes` takes it back with the attempt, as Jest does.

### Patch Changes

- 22f6272: Work a native jsdom file left queued no longer fails its last test with `window is not defined`. When the file's window is about to close, the worker runs the file's pending `setImmediate` and 0 ms `setTimeout` work while the window is still there (at most 50 turns or 50 ms), so a React commit that lands as the test ends runs, and React's scheduler still works in the next files. Then it clears the file's `setImmediate` and `setTimeout` work that is still pending, so none of it fires into the next file. Intervals and message ports are left alone, since a package shared by the worker's files may keep them. The new policy key is `orchestrator.windowFileWork` (`drain-then-cancel` for native projects, `outlives-file` for the Jest and Vitest dialects, which keep their behaviour). A timer cleared by its numeric id or through `node:timers` no longer holds up the wait, and a timeout that fired and was `refresh()`ed is still cleared. The default reporter now prints a dependency's stack frames for an error whose every frame is a dependency's or Node's, where it used to print none; where the error happened (a GitHub Actions annotation, the `provino` reporter's location) still comes from the user's own frames only.
- dbe800f: Three policy keys for the last Jest 30.5.2 differences, with nothing reading them yet: `ModulePolicy.reevaluatePatchingExternals` (a shared package that replaces a watched global or builtin export is evaluated per file; Jest `true`, neutral and Vitest `false`), `ExpectPolicy.outsideTestCounts` (`'drop'` or `'next-test'`: where the assertion counters made outside a test go; Jest `'next-test'`, neutral and Vitest `'drop'`), and `CorePolicy.boundaryTurns` gains `skippedTest`, `suiteStart`, `suiteEnd`, `runStart`, `retry`, `retryEnd` (an attempt that ends inside jest-circus's retry loop) and `retryExit`, with Jest's recorded values (`runtime/microtask-turns-*`). `LifecycleListener` and `EnvironmentInstance.onTestEvent` may return any thenable, not only a `Promise`. `ImportFile` takes an optional second argument, `evaluated`, which a loader calls as the test file's own evaluation ends; `FileRegistry.import` takes it as a third.
- c2e1bb1: `defineConfig({ dialect: 'jest' })` and `'vitest'` now type-check against the published packages. The dialects register their name on `DialectRegistry` by declaration merging, and the built declarations named `@provino/types`, which no install has, so `DialectName` was `never`. They now name `provino/config`, which exports `DialectRegistry`, `PluginRegistry` and `ProvidedContext` (augment those there). `provino`'s internal declarations no longer hold a second copy of the three.
- ce31acb: Error and help messages no longer name internal task ids. A non-empty `plugins` or `alsoServe` says `config key "plugins" isn't supported yet`; `provino --help` no longer says that a build loads the Jest dialect's code or points at the task that builds a refused flag; and the "not implemented yet", "not supported yet" and "not applied" texts of `provino run`, `provino jest` and `provino vitest`, the loader, the environments, core, the orchestrator, coverage, the transform and the inline snapshot matchers drop their task and decision references.
- 7b73d24: Fake timers no longer make a test or its hook "time out" at once. After `timers.setSystemTime(date)` and `timers.clearAllTimers()`, the fake `performance.now()` sat years from the real one, and the runtime read it for its own deadlines. A test (a past date) or its `afterEach` (a future one) ended "Test timed out" or "Hook timed out in 10000ms" without waiting, and an async test could get a 1 ms deadline or none. The runtime now reads the clock it captured before any test code ran, as it does for its timers. Under the Jest dialect, a custom environment's `handleTestEvent` no longer hears a negative `test.duration` after `jest.setSystemTime`: `startedAt` and `duration` read the real `Date.now`, as jest-circus's do.
- 0b12a9f: `provino jest` gives a promise chain a test leaves running as many microtask turns before the next hook or test as Jest 30.5.2 does: 20 from a test's end to its `afterEach`, 21 between hooks, 67 from the last `afterEach` to the next test's `beforeEach`, 66 between tests with no hooks. jest-circus awaits its six event handlers at every event it dispatches; Provino's own code took 2 turns, so an axios interceptor chain reached its mock adapter after `afterEach` had reset it, and a react-hook-form update landed outside `act()`. `CorePolicy.boundaryTurns` (`BoundaryTurns`) holds each boundary's turns; the neutral and Vitest values are all 0.
- e1ac91d: `provino jest --projects a b` (or a config's `projects`) no longer fails with Node's `ERR_INTERNAL_ASSERTION` when the projects share a CommonJS custom `resolver`, such as `ts-jest-resolver`. The Jest dialect loads what a Jest config names as jest-util's `requireOrImportModule` does: a plain `require` (an `import()` for `.mjs`/`.mts`, or when `require` refuses an ES module), so a config, reporter, watch plugin or results processor loads once per process, and a custom resolver is loaded once per process by its real path and shared by every project, as jest-resolve's `preloadedResolvers` is. A preset is still read afresh for each project, as Jest deletes it from `require.cache` first. Before, each project imported the resolver afresh at the same time, and a second fresh load of a CommonJS file removed its entry from Node's module cache while Node was still loading the first.
  
  A resolver that throws as it loads is `JEST_CONFIG_RESOLVER_LOAD_FAILED`, with a message that names the resolver and the first line of what it threw, and what it threw as the `cause`, and `provino jest` prints that error's stack, as jest-cli does. `@provino/config` no longer exports `importConfigModule` (only `loadConfigFile` called it, and its `withoutDefault` option, which served Jest's resolver, is gone): the `provino.config.*` loader runs fresh loads of one file (by its real path) one after another, so two runs that overlap on one config can't meet the same assertion.
- c5230cd: A matched test file that declares no tests fails, as it does in Jest 30.5.2 and Vitest 5.0.5. Under `provino jest`, a helper under `__tests__`, or a file of one empty `describe`, is a `FAIL` line with "Your test suite must contain at least one test.", counts as a failed suite, ends the run with exit code 1 (also under `--passWithNoTests`, which is about finding no files), and is `failed` with that message in `--json`, where Provino reported it as passed. A file whose tests are all skipped or todo, or that `-t` left no test of, declared some, so it is unchanged. Jest's rule is that a file which loaded and has no test result reads that way whatever errors it holds (an error circus files for a hook in a `describe` with no test, a timer that throws), where a file that threw while loading, or whose environment's teardown threw after it ran (Jest's `runTest` rejects then), keeps its own error, and a file that leaks (`--detectLeaks`) and has no test still reads that way, as Jest checks the results' length before the leaks. A file the worker's runner failed this way is `fail` whatever it declared, and the unhandled error it is charged with has the new origin `runner` (`UnhandledErrorOrigin`). The neutral policy and the Vitest dialect fail such a file too, unless `--passWithNoTests` is given, which is Vitest's rule; they passed it before. The `orchestrator` policy slice gains `noTestsFile: 'fail' | 'fail-unless-pass-with-no-tests' | 'pass'` (Jest `fail`; neutral `fail-unless-pass-with-no-tests`; the Vitest dialect the same, read from its source and not yet recorded), and `file-collect-end` gains `loadFailed`, set on a file that never loaded.
- f7a629d: Fixes from the pre-merge review of the reporter host: an install's `node_modules/provino` frames and a percent-encoded checkout path are hidden from Jest's failure text; a console `warn` or `error` keeps its whole stack (a code frame and every frame outside Provino) and a `prepareStackTrace` that returns no string no longer throws in the test's call; `getLastError()` fails the run for any truthy value (`JestReporterInstance.getLastError` returns `unknown`); `onRunComplete` hears `success: false` as Jest's does; `showStatus` follows Jest's in-band rule; `default` is verbose only when a project that runs is; `summaryThreshold: null` is Jest's default; an error a reporter throws is printed when no text reporter shows it; `Test run was interrupted.` is printed in watch mode only; the `github-actions` option `silent: false` is refused by name.
- d015c8e: A test or hook that times out prints Jest's own text under `provino jest` (`CorePolicy.timeouts.message`, `FormatTimeout`, `formatTimeout`), and a worker that dies of a signal sent to the whole process group is part of the cancellation, not an error of the run.
- cb4e5c6: Native and Vitest-dialect projects accept jsdom 26 to 31 (the `jsdom` peer range is now `>=26 <32`). jsdom 31 needs Node 22.22.2, 24.15 or later, which is jsdom's own requirement. Under jsdom 31, `new DOMRect(0, 0, 1, 1).toJSON()` and `performance.toJSON()` are built in the window's realm, so they were no `Object` in a test and failed `toStrictEqual` against a literal; the environment now copies a `toJSON()` result into an `Object` of the test's realm, as in Jest. A Vitest-dialect project is unchanged.
- 519a96a: A jsdom node is an instance of the test's own `Object`, and a `DOMException` of its `Error`, as in Jest: `document.createElement('div') instanceof Object` is true under `provino jest` and in a native project. jsdom roots `EventTarget.prototype` and `DOMException.prototype` in the window's own built-ins, which the test, running in the worker's realm, doesn't share; the environment now roots them in the worker's after it puts the window on the global. The `orchestrator` policy slice gains `windowIntrinsics` (`'worker' | 'window'`: neutral and Jest `worker`, Vitest `window`), and `EnvironmentSetupContext` gains `windowIntrinsics`, which `jsdomEnvironment` and the Jest environment adapter read. Code jsdom runs inside the window (a `<script>`) now sees those nodes outside its own `Object`.
- cffb867: `provino jest` prints a failed `node:assert` call as Jest 30.5.2 does. A test that fails with `assert.equal`, `strictEqual`, `deepStrictEqual`, `ok`, `notEqual`, `throws`, `doesNotThrow`, `match`, `rejects` or `fail` reads `assert.equal(received, expected)`, `Expected value to be equal to:`, the received value and a diff (jest-circus's `formatNodeAssertErrors`), where Provino printed Node's `AssertionError [ERR_ASSERTION]: …`; `failureMessages` and `failureDetails` in `--json` follow. The policy gains `core.shapeTestError` (`ShapeTestError`), a behaviour `(error, { expand })` that replaces each error attached to a test's result before it is reported (`--expand` reaches the diff of a failed `node:assert` call as it does Jest's); the Jest dialect sets it, the neutral policy leaves it `null`.
- 9a55f65: Each test file gets its own `process`, as Jest gives it: a copy of the worker's with listeners of its own and a copy of `env`, so an `exit`, `uncaughtException` or `SIGINT` listener a file (or its setup file) adds never reaches the next file in the worker and never runs at the worker's exit, a setup file that adds an `exit` listener per file no longer prints `MaxListenersExceededWarning`, and a file's `process.env` changes stay in the file. The `orchestrator` policy slice gains `processObject` (`'per-file' | 'shared'`: Jest and neutral `per-file`, Vitest `shared`), and `EnvironmentSetupContext` gains `processObject`, which `nodeEnvironment`, `jsdomEnvironment` and the Jest environment adapter read.
- 2da1a4b: `provino jest` hands a rejection Node reports after a test file's run to the process's own listeners, as Jest 30.5.2 does: jest-circus puts its error listeners on the process only while a file runs and takes the process's own off for it, so a promise chain a test leaves in a file that waits for no timer is reported after the run and goes to a listener such as the one Next.js's transformer installs, and no test fails. With no listener of the process's own, Provino still fails the test that left it (where Jest's process would die). `CorePolicy.errors.processListeners` (`alongside` neutral and Vitest, `per-file` Jest) places the listeners. Jest's `waitForUnhandledRejections` option is applied (`CorePolicy.errors.waitForUnhandledRejections`).
  
  A package Provino loads natively for a test file now loads with Node's CommonJS loader as Provino found it, so a patch code outside the test files made to it (Next.js's require hook, which next/jest's config and transformer install) no longer reaches the package's own `require`s, as jest-runtime never calls Node's loader: a jsdom file of a Next.js app no longer fails at load with `ReferenceError: Request is not defined` when the cache is empty. `ModulePolicy.nativeLoadPatches` (`apply` neutral and Vitest, `skip` Jest).
- d43672a: `provino vitest` supports `inject`: the values of the config's `test.provide` and of a global setup's `project.provide` (a global setup's value wins for a key both give) reach the tests, and an `injected: true` fixture reads its provided value over its default. Under `test.projects` every project gets the root's `test.provide` and what the root's global setup provided under its own values, whether or not it extends the root, and the root's global setup runs once, for the root. A global setup two projects list runs once for each, with that project. Each test file reads its own copy of the provided values (files share one under `isolate: false`). A value that can't be cloned is refused with Vitest's text, before any global setup runs.
- 3a87631: `provino jest` transforms a package under `node_modules` that `transformIgnorePatterns` let through, as Jest does, when Node can't load it natively: ES module syntax, a TypeScript or JSX extension, an asset extension such as `.css` (the claiming transform runs on it, as in Jest), or a CommonJS file Node fails to parse (JSX or Flow in a React Native package). `next/jest`'s `transpilePackages`, patterns that ignore no package, and React Native's preset now work. Such a file is transformed (by the project's transformer, or by Provino's own in place of the default `babel-jest`) and loaded per test file, and a CommonJS package that requires one is loaded per test file too, so both see one copy. Any other CommonJS package the patterns let through is still loaded by Node, once per worker. Under Jest's default patterns an ES module package that Node can't load fails with Jest's `Must use import to load ES Module` text in place of Node's `ERR_MODULE_NOT_FOUND`, under Jest's conditions (not for a `.cjs` file or a `"type": "commonjs"` package, and not where Node evaluates ES modules synchronously). `transformIgnorePatterns` that are not regular expressions, alone or joined with `|`, are a config error even with no transform.
  
  `@provino/types`: `TransformClaims`, `LoaderOptions.transformClaims`, `SerializedLoaderConfig.transformClaims` and `NeutralProject.standInTransformPatterns`.
- a7d9dda: Unhandled errors raised while a test runs, or between tests, now fail the file, as in Jest. `RunEnd` gains the optional `unownedError`.
- 55de21e: The policy has three new keys for the Vitest dialect: `snapshot.mismatch` (when a snapshot mismatch fails the test), `core.definitions.extendApi` (whether `test.extend` is there) and `core.definitions.messages` (the module that words a definition error). `WorkerKey` gains an optional `dialect`, and `NeutralProject` gains `importMetaEnv`. The neutral policy and the Jest dialect behave as before: a mismatch fails at the end of the test, and the Jest dialect has no `test.extend`.
- c2970a6: The Vitest dialect has its own `expect`: `@vitest/expect` 5.0.5's matchers (aliases, sinon-chai's names, `toSatisfy` and `toBeOneOf` included) over Provino's front end, failing with Chai's `AssertionError` and Vitest's messages and diff, with Chai loaded only on a failure or a Chai assertion (`expect(x).to.equal(1)`), `expect(value, message)`, and equality that judges values from another realm by their class. `ExpectTable` gains `assertionError`, `chain` and `equals` for it, its `messages` may leave the engine's own policy words out (`ExpectTableMessages`), `ExpectPolicy` gains `settlementCheck` and `messageArgument`, and A Vitest failure carries Vitest's diff (`SerializedError.diff` is now that text, and the dialect's `core.shapeTestError` adds it where an error has none). `SnapshotPolicy.mismatch: 'throw'` makes a snapshot that differs throw at the call, as Vitest's does. `@provino/expect` exports `policyMessages`, the one copy of the words for its async and counting policies.
- 4935658: Watch mode loads only under `--watch` and `--watchAll`. The watch driver, Jest's watch loop, the file watcher and the watch session are one chunk of the `provino` bundle that the bin imports when one of those flags is given, so no other run reads them. `JestWatchPluginError` moved to its own module in the dialect; its export is unchanged.
- Updated dependencies
- Updated dependencies [4a3ad73]
- Updated dependencies [43cab28]
- Updated dependencies [b4b4581]
- Updated dependencies [921fde7]
- Updated dependencies [514f338]
- Updated dependencies [bb82b45]
- Updated dependencies [8660a21]
- Updated dependencies [2ae79f4]
- Updated dependencies [cfb5974]
- Updated dependencies [b2ab699]
- Updated dependencies [22f6272]
- Updated dependencies [ad3db57]
- Updated dependencies [f8d64af]
- Updated dependencies [063753f]
- Updated dependencies [5a6e6de]
- Updated dependencies [dbe800f]
- Updated dependencies [28c95d9]
- Updated dependencies [12a9b2b]
- Updated dependencies [5a4dce2]
- Updated dependencies [1b058a4]
- Updated dependencies [a0569b8]
- Updated dependencies [9f7b73d]
- Updated dependencies [1674b0c]
- Updated dependencies [37b668a]
- Updated dependencies [6f49f83]
- Updated dependencies [7daea04]
- Updated dependencies [c730222]
- Updated dependencies [467aaf4]
- Updated dependencies [12ebe35]
- Updated dependencies [e3cac0e]
- Updated dependencies [c2e1bb1]
- Updated dependencies [021f020]
- Updated dependencies [2662c60]
- Updated dependencies [26b1b86]
- Updated dependencies [ce31acb]
- Updated dependencies [84407de]
- Updated dependencies [7b73d24]
- Updated dependencies [ba5e5f7]
- Updated dependencies [334af48]
- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
- Updated dependencies [e79a080]
- Updated dependencies [f6e0ab6]
- Updated dependencies [73dbb1b]
- Updated dependencies [983f094]
- Updated dependencies [0b12a9f]
- Updated dependencies [7c3711a]
- Updated dependencies [9cf3a32]
- Updated dependencies [26ed357]
- Updated dependencies [26ed357]
- Updated dependencies [1562aa0]
- Updated dependencies [646c3e3]
- Updated dependencies [646c3e3]
- Updated dependencies [9d2fa14]
- Updated dependencies [4534450]
- Updated dependencies [475232b]
- Updated dependencies [59a0eee]
- Updated dependencies [e1ac91d]
- Updated dependencies [5ec4d3b]
- Updated dependencies [209f097]
- Updated dependencies [3872fb2]
- Updated dependencies [c8e34ba]
- Updated dependencies [14850e9]
- Updated dependencies [7a650ed]
- Updated dependencies [c5230cd]
- Updated dependencies [493ebff]
- Updated dependencies [929e910]
- Updated dependencies [09fc2b2]
- Updated dependencies [a43cb01]
- Updated dependencies [f7a629d]
- Updated dependencies [f7a629d]
- Updated dependencies [c5230cd]
- Updated dependencies [f7a629d]
- Updated dependencies [f7a629d]
- Updated dependencies [d015c8e]
- Updated dependencies [2b12e4a]
- Updated dependencies [a602762]
- Updated dependencies [cb4e5c6]
- Updated dependencies [519a96a]
- Updated dependencies [948b86b]
- Updated dependencies [dd8b08f]
- Updated dependencies [19fa8ff]
- Updated dependencies [e33f3ad]
- Updated dependencies [cffb867]
- Updated dependencies [5e4678d]
- Updated dependencies [c5779ab]
- Updated dependencies [9a55f65]
- Updated dependencies [2da1a4b]
- Updated dependencies [d43672a]
- Updated dependencies [7f05c04]
- Updated dependencies [c78c531]
- Updated dependencies [feb5543]
- Updated dependencies [d464f91]
- Updated dependencies [133727f]
- Updated dependencies [a56ca80]
- Updated dependencies [3872fb2]
- Updated dependencies [6186141]
- Updated dependencies [fe9ad4f]
- Updated dependencies [a2764b2]
- Updated dependencies [dbb0604]
- Updated dependencies [1f0842e]
- Updated dependencies [3a87631]
- Updated dependencies [d3d0649]
- Updated dependencies [30b872f]
- Updated dependencies [ecc8972]
- Updated dependencies [c2970a6]
- Updated dependencies [beec654]
- Updated dependencies [4935658]
- Updated dependencies [240b88d]
- Updated dependencies [4f255d8]
- Updated dependencies [40d09d1]
- Updated dependencies [a21fdff]
- Updated dependencies [8bdbeff]
  - provino@0.1.0

## 0.1.0-rc.17

### Patch Changes

- cb4e5c6: Native and Vitest-dialect projects accept jsdom 26 to 31 (the `jsdom` peer range is now `>=26 <32`). jsdom 31 needs Node 22.22.2, 24.15 or later, which is jsdom's own requirement. Under jsdom 31, `new DOMRect(0, 0, 1, 1).toJSON()` and `performance.toJSON()` are built in the window's realm, so they were no `Object` in a test and failed `toStrictEqual` against a literal; the environment now copies a `toJSON()` result into an `Object` of the test's realm, as in Jest. A Vitest-dialect project is unchanged.
- Updated dependencies [cb4e5c6]
  - provino@0.1.0-rc.17

## 0.1.0-rc.16

### Patch Changes

- 519a96a: A jsdom node is an instance of the test's own `Object`, and a `DOMException` of its `Error`, as in Jest: `document.createElement('div') instanceof Object` is true under `provino jest` and in a native project. jsdom roots `EventTarget.prototype` and `DOMException.prototype` in the window's own built-ins, which the test, running in the worker's realm, doesn't share; the environment now roots them in the worker's after it puts the window on the global. The `orchestrator` policy slice gains `windowIntrinsics` (`'worker' | 'window'`: neutral and Jest `worker`, Vitest `window`), and `EnvironmentSetupContext` gains `windowIntrinsics`, which `jsdomEnvironment` and the Jest environment adapter read. Code jsdom runs inside the window (a `<script>`) now sees those nodes outside its own `Object`.
- Updated dependencies [7a650ed]
- Updated dependencies [519a96a]
- Updated dependencies [19fa8ff]
- Updated dependencies [c5779ab]
- Updated dependencies [feb5543]
- Updated dependencies [240b88d]
- Updated dependencies [40d09d1]
- Updated dependencies [8bdbeff]
  - provino@0.1.0-rc.16

## 0.1.0-rc.15

### Patch Changes

- d43672a: `provino vitest` supports `inject`: the values of the config's `test.provide` and of a global setup's `project.provide` (a global setup's value wins for a key both give) reach the tests, and an `injected: true` fixture reads its provided value over its default. Under `test.projects` every project gets the root's `test.provide` and what the root's global setup provided under its own values, whether or not it extends the root, and the root's global setup runs once, for the root. A global setup two projects list runs once for each, with that project. Each test file reads its own copy of the provided values (files share one under `isolate: false`). A value that can't be cloned is refused with Vitest's text, before any global setup runs.
- Updated dependencies [a0569b8]
- Updated dependencies [1674b0c]
- Updated dependencies [d43672a]
- Updated dependencies [beec654]
  - provino@0.1.0-rc.15

## 0.1.0-rc.14

### Patch Changes

- Updated dependencies [f8d64af]
  - provino@0.1.0-rc.14

## 0.1.0-rc.13

### Patch Changes

- Updated dependencies [ad3db57]
  - provino@0.1.0-rc.13

## 0.1.0-rc.12

### Patch Changes

- 22f6272: Work a native jsdom file left queued no longer fails its last test with `window is not defined`. When the file's window is about to close, the worker runs the file's pending `setImmediate` and 0 ms `setTimeout` work while the window is still there (at most 50 turns or 50 ms), so a React commit that lands as the test ends runs, and React's scheduler still works in the next files. Then it clears the file's `setImmediate` and `setTimeout` work that is still pending, so none of it fires into the next file. Intervals and message ports are left alone, since a package shared by the worker's files may keep them. The new policy key is `orchestrator.windowFileWork` (`drain-then-cancel` for native projects, `outlives-file` for the Jest and Vitest dialects, which keep their behaviour). A timer cleared by its numeric id or through `node:timers` no longer holds up the wait, and a timeout that fired and was `refresh()`ed is still cleared. The default reporter now prints a dependency's stack frames for an error whose every frame is a dependency's or Node's, where it used to print none; where the error happened (a GitHub Actions annotation, the `provino` reporter's location) still comes from the user's own frames only.
- Updated dependencies [22f6272]
  - provino@0.1.0-rc.12

## 0.1.0-rc.11

### Patch Changes

- Updated dependencies [514f338]
- Updated dependencies [bb82b45]
- Updated dependencies [8660a21]
- Updated dependencies [2ae79f4]
- Updated dependencies [cfb5974]
- Updated dependencies [b2ab699]
  - provino@0.1.0-rc.11

## 0.1.0-rc.10

### Patch Changes

- Updated dependencies [4a3ad73]
- Updated dependencies [43cab28]
- Updated dependencies [b4b4581]
- Updated dependencies [921fde7]
  - provino@0.1.0-rc.10

## 0.1.0-rc.9

### Patch Changes

- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
  - provino@0.1.0-rc.9

## 0.1.0-rc.8

### Patch Changes

- Updated dependencies [4534450]
  - provino@0.1.0-rc.8

## 0.1.0-rc.7

### Minor Changes

- e3cac0e: The dialects are add-on installs. `provino` no longer bundles `@provino/dialect-jest` or `@provino/dialect-vitest`, nor their Jest, Babel and Chai packages: install `@provino/dialect-jest` beside `provino`, at `provino`'s own version, to run `provino jest` (`pnpm add -D @provino/dialect-jest@<the provino version>`), and `@provino/dialect-vitest` for `provino vitest`. Without the add-on, or with one of another version, the command prints that install line, the version filled in, and exits 1 (`PROVINO_DIALECT_NOT_INSTALLED`, `PROVINO_DIALECT_VERSION_MISMATCH`); an add-on that runs on another copy of `provino` than the one running (a global install, `pnpm dlx`) is refused the same way, naming both (`PROVINO_DIALECT_OTHER_PROVINO`). The add-on is resolved from the project's own install, from the config's directory. `ConfigError` gains `subject`: the dialect or top-level key it refused. Each dialect names `provino` as a peer and runs on its engine through `provino/internal/*` subpaths, which are internal and promise no semver. A project that uses only `provino.config` installs nothing from Jest or Vitest.

### Patch Changes

- c2e1bb1: `defineConfig({ dialect: 'jest' })` and `'vitest'` now type-check against the published packages. The dialects register their name on `DialectRegistry` by declaration merging, and the built declarations named `@provino/types`, which no install has, so `DialectName` was `never`. They now name `provino/config`, which exports `DialectRegistry`, `PluginRegistry` and `ProvidedContext` (augment those there). `provino`'s internal declarations no longer hold a second copy of the three.
- ce31acb: Error and help messages no longer name internal task ids. A non-empty `plugins` or `alsoServe` says `config key "plugins" isn't supported yet`; `provino --help` no longer says that a build loads the Jest dialect's code or points at the task that builds a refused flag; and the "not implemented yet", "not supported yet" and "not applied" texts of `provino run`, `provino jest` and `provino vitest`, the loader, the environments, core, the orchestrator, coverage, the transform and the inline snapshot matchers drop their task and decision references.
- 7b73d24: Fake timers no longer make a test or its hook "time out" at once. After `timers.setSystemTime(date)` and `timers.clearAllTimers()`, the fake `performance.now()` sat years from the real one, and the runtime read it for its own deadlines. A test (a past date) or its `afterEach` (a future one) ended "Test timed out" or "Hook timed out in 10000ms" without waiting, and an async test could get a 1 ms deadline or none. The runtime now reads the clock it captured before any test code ran, as it does for its timers. Under the Jest dialect, a custom environment's `handleTestEvent` no longer hears a negative `test.duration` after `jest.setSystemTime`: `startedAt` and `duration` read the real `Date.now`, as jest-circus's do.
- 55de21e: The policy has three new keys for the Vitest dialect: `snapshot.mismatch` (when a snapshot mismatch fails the test), `core.definitions.extendApi` (whether `test.extend` is there) and `core.definitions.messages` (the module that words a definition error). `WorkerKey` gains an optional `dialect`, and `NeutralProject` gains `importMetaEnv`. The neutral policy and the Jest dialect behave as before: a mismatch fails at the end of the test, and the Jest dialect has no `test.extend`.
- c2970a6: The Vitest dialect has its own `expect`: `@vitest/expect` 5.0.5's matchers (aliases, sinon-chai's names, `toSatisfy` and `toBeOneOf` included) over Provino's front end, failing with Chai's `AssertionError` and Vitest's messages and diff, with Chai loaded only on a failure or a Chai assertion (`expect(x).to.equal(1)`), `expect(value, message)`, and equality that judges values from another realm by their class. `ExpectTable` gains `assertionError`, `chain` and `equals` for it, its `messages` may leave the engine's own policy words out (`ExpectTableMessages`), `ExpectPolicy` gains `settlementCheck` and `messageArgument`, and A Vitest failure carries Vitest's diff (`SerializedError.diff` is now that text, and the dialect's `core.shapeTestError` adds it where an error has none). `SnapshotPolicy.mismatch: 'throw'` makes a snapshot that differs throw at the call, as Vitest's does. `@provino/expect` exports `policyMessages`, the one copy of the words for its async and counting policies.
- Updated dependencies [28c95d9]
- Updated dependencies [12a9b2b]
- Updated dependencies [5a4dce2]
- Updated dependencies [1b058a4]
- Updated dependencies [9f7b73d]
- Updated dependencies [6f49f83]
- Updated dependencies [7daea04]
- Updated dependencies [c730222]
- Updated dependencies [467aaf4]
- Updated dependencies [12ebe35]
- Updated dependencies [e3cac0e]
- Updated dependencies [c2e1bb1]
- Updated dependencies [021f020]
- Updated dependencies [2662c60]
- Updated dependencies [26b1b86]
- Updated dependencies [ce31acb]
- Updated dependencies [84407de]
- Updated dependencies [7b73d24]
- Updated dependencies [ba5e5f7]
- Updated dependencies [334af48]
- Updated dependencies [c8e34ba]
- Updated dependencies [30b872f]
- Updated dependencies [ecc8972]
- Updated dependencies [c2970a6]
  - provino@0.1.0-rc.7

## 0.1.0-rc.6

### Patch Changes

- @provino/core@0.1.0-rc.6
  - @provino/env-shared@0.1.0-rc.6
  - @provino/expect@0.1.0-rc.6
  - @provino/mock@0.1.0-rc.6
  - @provino/policy@0.1.0-rc.6
  - @provino/resolver@0.1.0-rc.6
  - @provino/timers@0.1.0-rc.6
  - @provino/types@0.1.0-rc.6

## 0.1.0-rc.5

### Patch Changes

- Updated dependencies [fb1e2ad]
  - @provino/timers@0.1.0-rc.5
  - @provino/core@0.1.0-rc.5
  - @provino/env-shared@0.1.0-rc.5
  - @provino/expect@0.1.0-rc.5
  - @provino/mock@0.1.0-rc.5
  - @provino/policy@0.1.0-rc.5
  - @provino/resolver@0.1.0-rc.5
  - @provino/types@0.1.0-rc.5

## 0.1.0-rc.4

### Patch Changes

- @provino/core@0.1.0-rc.4
  - @provino/env-shared@0.1.0-rc.4
  - @provino/expect@0.1.0-rc.4
  - @provino/mock@0.1.0-rc.4
  - @provino/policy@0.1.0-rc.4
  - @provino/resolver@0.1.0-rc.4
  - @provino/timers@0.1.0-rc.4
  - @provino/types@0.1.0-rc.4

## 0.1.0-rc.3

### Patch Changes

- @provino/core@0.1.0-rc.3
  - @provino/env-shared@0.1.0-rc.3
  - @provino/expect@0.1.0-rc.3
  - @provino/mock@0.1.0-rc.3
  - @provino/policy@0.1.0-rc.3
  - @provino/resolver@0.1.0-rc.3
  - @provino/timers@0.1.0-rc.3
  - @provino/types@0.1.0-rc.3

## 0.1.0-rc.2

### Patch Changes

- d015c8e: A test or hook that times out prints Jest's own text under `provino jest` (`CorePolicy.timeouts.message`, `FormatTimeout`, `formatTimeout`), and a worker that dies of a signal sent to the whole process group is part of the cancellation, not an error of the run.
- Updated dependencies [d015c8e]
  - @provino/types@0.1.0-rc.2
  - @provino/core@0.1.0-rc.2
  - @provino/env-shared@0.1.0-rc.2
  - @provino/expect@0.1.0-rc.2
  - @provino/mock@0.1.0-rc.2
  - @provino/policy@0.1.0-rc.2
  - @provino/resolver@0.1.0-rc.2
  - @provino/timers@0.1.0-rc.2

## 0.1.0-rc.1

### Patch Changes

- @provino/core@0.1.0-rc.1
  - @provino/env-shared@0.1.0-rc.1
  - @provino/expect@0.1.0-rc.1
  - @provino/mock@0.1.0-rc.1
  - @provino/policy@0.1.0-rc.1
  - @provino/resolver@0.1.0-rc.1
  - @provino/timers@0.1.0-rc.1
  - @provino/types@0.1.0-rc.1

## 0.1.0-rc.0

### Minor Changes

- 73dbb1b: `provino jest` runs the changed-file flags: `-o`/`--onlyChanged`, `--changedSince`, `--lastCommit`, `--changedFilesWithAncestor`, `--findRelatedTests` and `--onlyFailures`/`-f`, which were refused. They select the files Jest 30.5.2 selects (git, hg and Sapling, Jest's own commands; the dependency graph by haste's extractor; the failed files from the results history), for a run and for `--listTests`, with Jest's no-tests texts and exit codes. A project's own `dependencyExtractor` is applied, with haste's extractor as its fallback; `DependencyExtractor`'s `fallback` returns a `Set<string>`, as jest-haste-map's does, so an extractor may add to it.
  
  `@provino/dialect-jest/affected` now holds the working provider (`jestChangedFiles`) and extractor (`jestDependencyExtractor`), and `@provino/dialect-jest/node` gains `jestChangedNoTestsMessage`, `jestChangedFilesErrorText` and `JEST_NO_SCM_TEXT`.
- 983f094: Contracts for changed-file and affected-test selection (the groundwork for `--onlyChanged`, `--findRelatedTests` and `--watch` under `provino jest`; nothing selects by them yet). `@provino/types` gains `ChangedFiles`, `ChangedFilesOptions`, `ChangedFilesProvider`, `DependencyExtractor`, `DependencyExtractorFactory` and `AffectedSelection`; `OrchestratorPolicy` gains `changedFiles` and `affected` (`extractor`, `mockEdges`, `invalidateAll`, `graph`); `FileJob` gains `staleModules`; `Loader` gains `dropRecords`; `NeutralProject` gains `watch` and `affected`. `@provino/dialect-jest` adds the `@provino/dialect-jest/affected` entry, whose `jestChangedFiles` and `jestDependencyExtractor` throw `ORCH_NOT_IMPLEMENTED` until they are built.
- 7c3711a: `provino jest` resolves the imports of a test file Jest runs as CommonJS with Jest's CommonJS conditions, as jest-runtime does: an `import` that the project's transform would turn into `require` takes a dual package's `require` entry, not its `import` one, in the test file and in every module it loads. A file Jest runs as an ES module (`.mjs`, a `"type": "module"` package's `.js`, or an extension in `extensionsToTreatAsEsm`, with Node's `--experimental-vm-modules`) keeps the `import` entry. `@testing-library/jest-dom/jest-globals` now loads its CommonJS build beside `@jest/globals`. A package with only an `import` entry is not found from a file Jest runs as CommonJS, as in Jest, so a virtual `jest.mock` of it serves the import. Other dialects resolve each edge as it is written.
  
  `provino`'s `exports` give every subpath a `default` condition naming its `import` file, so `require('provino')` (and a test file Jest runs as CommonJS that imports it) loads the ES module through Node's `require(esm)`.
  
  A dual package's `module-sync` entry is taken as Jest takes it: by every edge of a file Jest runs as an ES module, and by a file Jest runs as CommonJS only when Node evaluates ES modules synchronously (24.9 and later, under `--experimental-vm-modules`); a `jest.mock` of such a package resolves to the same file.
  
  `@provino/types`: `ModulePolicy.edgeResolveKind`, `ModulePolicy.moduleSyncCondition`, `LoaderOptions.esmExtensions`, `SerializedLoaderConfig.esmExtensions` and `NeutralResolution.esmExtensions`.
- 26ed357: Coverage for `provino jest`. `--coverage`, `--collectCoverage` and the `collectCoverage` key collect coverage and write Jest's reports (`coverageReporters`, `coverageDirectory`, `collectCoverageFrom` with the files no test loaded at zero, `coveragePathIgnorePatterns`, `forceCoverageMatch`), with the text reports on stdout as Jest prints them. Both providers work: `coverageProvider: 'babel'` (Istanbul) and `'v8'`. `coverageThreshold` is checked as Jest checks it, and a miss prints Jest's `Jest: …` lines and exits 1. Workers and shards merge into one report, and `--json`'s results carry `coverageMap`.
  
  `RunSummary.coverage` holds a run's merged coverage, moved back to the sources, and `CoverageSummary.untestedFailures` the files no test loaded whose coverage could not be made. The Jest dialect's `/node` entry adds `jestCoverageFilter`, `jestCoverageOptions` and `jestCoverageTexts`, and `AggregatedResult.coverageMap`.
- 26ed357: Coverage under `provino jest` follows Jest 30.5.2 more closely. With Jest's default babel-jest transform, only the files under the process's working directory are instrumented, as babel-jest's `cwd` does (`cd packages/a && jest` with `rootDir: '../..'`). Every coverage entry carries Istanbul's own `_coverageSchema`, the value Jest writes. A source that is not on disk but whose source map carries its text is shown in the reports from that text. A run without coverage loads none of the coverage code.
  
  `SerializedCoverageConfig.instrumentRoot` is the root Istanbul instruments within when it is not `projectRoot`, `CoverageSummary.sources` holds the text of sources not on disk, and `jestCoverageFilter` takes `{ babelInstruments }`.
- ddb10bf: Coverage groundwork for `provino jest`: `@provino/types` gains `IstanbulFileCoverageData`, `SerializedCoverageConfig`, `RunCoverageOptions`, `CoverageThresholdGroup`, `CompiledModuleInfo`, `CoverageSummary.map`, `SerializedProjectConfig.coverage` and `NeutralProject.coverage`; the `coverage` worker event's `fileId` may be `null`; and the `coverage` policy slice gains `v8Conversion`, `v8HitCounts`, `istanbulVariable` and `thresholdMessages` (Jest's texts and values in `@provino/dialect-jest`). The transform pipeline takes an `instrumenter`. Nothing collects coverage yet.
- 1562aa0: `coverageThreshold` for `provino jest`. A run that collects coverage checks the global, path and glob groups as Jest does (a glob group file by file, negative thresholds as a cap on the uncovered count, a group no file matched as not found), prints Jest's `Jest: ...` lines on stderr after the reports and exits 1 when one is missed, with `success: false` in `--json`. The config key no longer warns that it is read but not applied.
- 646c3e3: `coverageProvider: 'v8'` now counts a CommonJS module as Jest does: the vm script and the wrapper the loader compiles the module in count nowhere but as the module's own function, at any worker count. A file that ends in types has a statement on each of their lines, as Jest's documented `babel-jest` with `@babel/preset-typescript` reports it. The new policy key `coverage.v8Hashbang` (Jest: `removed`) reproduces Jest's offsets for a module that starts with a hashbang. A module's code and map cross from the workers once per run: `WorkerInit.coverageModules` names what the coordinator already holds, and a worker sends those as an `ExecutedModuleRef`.
- 646c3e3: Jest's `v8` coverage provider for `provino jest`. `coverageProvider: 'v8'` collects V8's coverage in each worker and converts it as Jest 30.5's v8 provider does (`v8-to-istanbul`, with `@bcoe/v8-coverage`'s merge of every worker's take), so the reports, `coverage-summary.json` and the text report carry Jest's numbers; a file no test loaded is reported at zero over its whole size, as Jest does. `ExecutedModuleInfo` carries the transformed `code` V8 counted and the `map` back to the source, which the coordinator converts from.
- 475232b: The first built packages: each ships ESM and declarations in `dist`, and its API is reported in `etc/` and checked by `pnpm hygiene`. `provino` gains the `.`, `/globals`, `/config`, `/reporters`, `/environment` and `/jest` entry points beside `/node`, and a `--version` flag.
- 209f097: `provino jest` prints the `github-actions` reporter's result tree with `silent: false` (B23d A4), in the run's own colours. `TextStyle` gains `inverse`, which chalk's `inverse` is, and `provino/reporters`' `createStyle` provides it.
- 3872fb2: `provino jest` runs the project's `globalSetup` and `globalTeardown` in the coordinator, as Jest does: once per distinct path, in the order Jest's sequenced list reaches the projects, then the root config's own hooks (Jest's `globalConfig.globalSetup`, with `projects`), with `(globalConfig, projectConfig)`, through the project's transform (a TypeScript file, or one babel-jest or ts-jest handles). `globalConfig.testPathPatterns` is the `TestPathPatterns` object Jest 30 passes. A hook that throws ends the run with Jest's text, class and exit code, and a thrown value that is no Error is printed as pretty-format prints it. Ctrl+C or SIGTERM stops waiting for a hook that hangs, and the second Ctrl+C does not wait for a teardown. `OrchestratorPolicy.globalSetup` gains `teardownOrder` and `failure` (a behaviour, type `GlobalSetupFailure`: `(thrown, { hook, path }) => Error`; Jest's rewrites the thrown error's message in place and keeps its class, `@provino/dialect-jest/global-setup` exports it as `globalSetupFailure` and `@provino/policy` has the neutral one), `NeutralProject` gains `globalSetupArgs` (`GlobalSetupArgs`: the reader's own `globalConfig` and `projectConfig` objects, which never cross to a worker and are not JSON), `@provino/dialect-jest/node` exports `jestRunGlobalHooks`, and each file now sends one `deps` event with the modules it loaded, as `WorkerEvent`'s `{ added, ids }`: a worker names each module path once and sends its number after that.
- 14850e9: `provino jest` writes inline snapshots as Jest 30.5.2 does: a new one, or one that differs under `-u`, goes into the test file once the file ends, the call reprinted with Babel's generator exactly as jest-snapshot does (Babel is loaded only when a snapshot is written, from the project's install first, then Provino's pinned copy), and the file formatted with the project's Prettier 3 when it has one (Prettier 2 writes unformatted, with a warning). Jest's errors are kept: one call reached twice fails its file, and a file that fails that way counts none of its tests. A project's `snapshotResolver` is applied, loaded through each test file's registry, with Jest's texts for a resolver that lacks a member or doesn't invert itself. After a run, the snapshot files no test file has are reported (and removed under `-u`) in the Snapshot Summary, as Jest's `cleanup` does, through a custom resolver's inverse too. `SnapshotPolicy` gains `inline.writer`, `inline.prettierPath`, `resolverFactory` and `obsoleteFiles`; `SnapshotFileReport` gains `inline` (`InlineSnapshotEdit[]`); `SnapshotMessages` gains the optional `noInlineFrame` (the dialect's own error for an inline snapshot whose call has no frame to write at; Jest's is its plain `Error`); `SnapshotRunSummary` gains `filesRemovedList`; `FileResult` gains `resultsDiscarded`; `SerializedProjectConfig` and `NeutralProject` gain `snapshotResolver`. New types: `InlineSnapshotEdit`, `InlineSnapshotWriter`, `InlineSnapshotWriterFactory`, `InlineSnapshotWriteOptions`, `SnapshotResolver`, `SnapshotResolverFactory`. `@provino/dialect-jest/inline-snapshots` exports `jestInlineSnapshotWriter`, and `@provino/dialect-jest/runtime` exports `jestSnapshotResolver`.
- 493ebff: A custom Jest environment's `handleTestEvent` is called (T8.5): the file's run reports jest-circus's events, in circus's order and with its fields, to the environment (`setup`, the definition events, `run_start`, `run_describe_start`, `test_start`, the hooks, `test_fn_*`, `test_done`, `test_retry`, `describe_retry`, `concurrent_tests_*`, `run_finish`, `teardown`), awaited as circus awaits them. `@provino/types` gains `LifecycleEvent`, `LifecycleHookKind`, `LifecycleHookRef`, `LifecycleListener`, `LifecycleMode` and `LifecycleRef`, and `EnvironmentInstance.onTestEvent` now takes a `LifecycleEvent`; a run whose environment has no handler pays nothing. The `jest-environment` adapter passes the environment class Jest's `globalConfig`.
- 929e910: `provino jest` runs in band as Jest does, and takes `--filter`, `--projects` and `--debug` (T9.9). `-i`, one file, one worker, or up to 20 files that ran under a second last time (and no `workerIdleMemoryLimit`) run the files in the bin's own process, with a test's `console` still buffered per file, so a test sees what the global setup put on `globalThis`. The `orchestrator` policy slice's `runInBand: { auto }` becomes `inBand: { single, fastFileCount, slowMs }` (Jest `{ true, 20, 1000 }`; Vitest and neutral `{ false, 0, 0 }`), and `WorkerInit` gains `captureConsole`. `--filter` loads a module that returns `{ filtered }` per project (with Jest's `setup`, `--skipFilter` and its errors), `--projects` reads the configs of the paths it lists, and `--debug` prints `{ configs, globalConfig, version }` before the run. `@provino/dialect-jest/node` gains `loadJestFilter` and `jestDebugText`. `RunInfo` gains `inBand`, which `createJestReporterHost` reads for `showStatus` when it is given none. A file's path in `provino jest`'s output is relative to the working directory, as in Jest, also when the config's `rootDir` is another directory. `provino run --detectOpenHandles` (in band) now captures a test's `console` and hands it to the reporters, where it used to go straight to stdout.
- 09fc2b2: `provino jest --json` writes Jest's results: `--json` prints them on stdout (or to `--outputFile`, saying `Test results written to: <path>`), `--useStderr` sends the rest of the output to stderr, `--testLocationInResults` adds each test's `location`, and a `testResultsProcessor` receives Jest's `AggregatedResult` and its return value is what is written and decides the exit code. `@provino/dialect-jest` gains the `./results` entry (Jest 30.5's result shapes and the collector that builds them from a run's events), and `@provino/types` gains `SerializedError.details`, `FileResult.snapshot` and `FileInfo.projectIndex`.
  
  `provino jest --collectTests` discovers and reports every test without running a hook or a body: the tree on stdout, or Jest's JSON with `--json` (each test `passed` with `wouldRun`, `pending` or `todo`), and `No tests found.` when nothing matches. `@provino/types` gains `FileJob.collectOnly`; `@provino/dialect-jest/node` gains `jestCollectedText`.
- a43cb01: `provino jest --randomize` and `--seed` (T5.13): each file's suites are shuffled with jest-circus's own generator (pure-rand's xoroshiro128+ and Fisher-Yates), so a seed gives the order Jest gives, and the results and the verbose list show the tests in that order. The `core` slice gains `shuffle` (`ShuffleFactory`; `null` cannot shuffle, Jest's is `jestShuffle` from `@provino/dialect-jest/runtime`), `SerializedProjectConfig` and `NeutralProject` gain `randomize`, and `TaskResult` and `FileResult` gain `childOrder`, the order a shuffled suite ran its children in.
  
  `jest.retryTimes(n, { entireDescribe: true })` (T5.10): a describe block, or the whole file when called at its top level, runs again, hooks and every test below, while a test in it fails; the last attempt stands, with the dropped attempts' errors kept under `logErrorsBeforeRetry`. `GlobalsHost` gains `setDescribeRetry`, and `DescribeRetry` and `DescribeRetryResult` are exported.
  
  A dropped describe attempt is reported as Jest reports it: each test in it has a `test-attempt-end` with `willRetry: true`, which now carries the attempt's own `assertions` and `passingAssertions` (`RuntimeEvent`), so a Jest reporter's `onTestCaseResult` hears every attempt with its status and passing assertions, and the result of the attempt that stood carries that attempt's counts. Blocks that run side by side keep their attempts apart, an error a test had before the attempt (a parent `beforeAll`'s) no longer retries the block, an error charged late to an ended test retries it as jest-circus does, and a fractional `--seed` is taken as Jest takes it.
- f7a629d: `provino jest` runs Jest reporters: `--reporters` and the `reporters` config key take `default`, `agent`, `summary` (with `summaryThreshold`), `github-actions` and any module that exports a Jest reporter class, which is constructed and called as Jest calls it (`onRunStart`, `onTestFileStart`, `onTestCaseStart`, `onTestCaseResult`, `onTestFileResult`, `onRunComplete`, `getLastError`). A failed file prints Jest's own failure text and code frame, with Provino's frames hidden, and a console call under Jest keeps its call site (`at Object.log (file.test.ts:4:11)`). `provino run --reporter summary` prints the totals alone. `@provino/types` gains `TextStyle` and the policy key `orchestrator.consoleOrigin` (`stack` for Jest); `@provino/dialect-jest/node` gains `jestReporterPlan`, `loadJestReporters` and `createJestReporterHost`.
- f7a629d: `provino jest` prints Jest's closing line (`Ran all test suites ...`), the Snapshot Summary and the per-file snapshot lines. The text reporters take a `fileNotes` option.
- f7a629d: `provino jest` runs the third-party reporters real projects name (jest-junit, jest-silent-reporter, jest-html-reporters, vscode-jest's reporter, `testResultsProcessor: jest-sonar-reporter`) with Jest's text on 20 files. Jest's own `github-actions` reporter is the one `provino jest` runs, a console entry's call site renders through `jest-message-util` (a code frame for `warn` and `error`), `failureDetails[i]` has the `message`, `stack` and `name` a reporter reads, and a failing frame is named as Jest names it (`at Object.toBe`): `ModulePolicy.stackFrameNames`, and `jestConsoleTrace` in `@provino/dialect-jest/node`. The text reporters take a `consoleTrace` option.
- 2b12e4a: `provino jest --watch` gains Jest 30.5.2's `u` key (a run that updates the failing snapshots), the `i` key's interactive failed-test and snapshot modes, and third-party `watchPlugins` (jest-watch-typeahead among them), which were refused: each plugin is loaded and built as Jest builds it, hears `onFileChange`, `shouldRunTestSuite` and `onTestRunComplete`, and a plugin that fails to load or takes a key another plugin or Jest holds ends watch mode before any run with Jest's text and exit 1.
  
  `@provino/dialect-jest/node` gains the two interactive modes, the plugin host (`loadJestWatchPlugin`, `checkJestWatchPluginConflicts`, `JestWatchPluginError`), and `JestWatchHost.listTests` and `cwd`; `jestUpdateSnapshotsPlugin` takes no argument.
- a602762: `provino jest --watch` and `--watchAll` run Jest 30.5.2's watch mode, which was refused: the first run at once, a run after each change on one warm pool, and the keys `a`, `f`, `o`, `p`, `t`, `q`, `w`, `c`, Enter, Esc, Ctrl+C and Ctrl+D with Jest's usage text, pattern prompts and closing lines. `--watch` outside a repository says so and exits 1, as Jest does. A change saved while a run is going starts one more run when it ends (Jest drops it). The `u` and `i` keys, third-party `watchPlugins`, and `--coverage`, `--collectTests` and `--detectOpenHandles` in watch mode are not built yet, and say so.
  
  `@provino/dialect-jest/node` gains the watch driver (`startJestWatch` over a `JestWatchHost`) and its parts, and `OrchestratorPolicy.watch` gains `interruptedFiles` (`report`, or Jest's `drop`: what an interrupted watch run reports of the files it killed).
- 7f05c04: The `provino` reporter, Provino's own live output, is what an interactive terminal gets when no reporter is named, under `provino run` and `provino jest`: a terminal that is not CI, not an agent's and not `TERM=dumb`, outside watch mode and without `--verbose`. Pipes, CI, agents, editors, watch mode, `--verbose` and any named reporter keep Jest's text. `ReporterChoice` gains `'provino'` and `['provino', { tree?, map? }]` (the views come later) and the reserved `'html'` and `['html', { outputFile? }]` (a usage error until the HTML report is built). `RunOptions.emoji: false` and `--no-emoji` (also taken by `provino jest`, before Jest's parser) give plain symbols. The reporter's code is its own chunk of the bundle, loaded only when it is chosen. The cursor it hides is shown again on `exit`, so a `process.exit` (`--forceExit`, a second signal) leaves the terminal as it was.
  
  `@provino/dialect-jest`: the config reader takes `hostReporters` (`NormalizeOptions`), names it keeps bare in `reporters` and `--reporters` instead of resolving them as modules, and `jestReporterPlan` takes them as `{ hostReporters }` and plans each as a `host` step (`JestReporterStep`). A path such as `./provino` is still a module.
  
  `@provino/reporters`: the `provino` reporter keeps a file's counts when the next file starts on the same worker before it has ended, as a run in band does.
  
  The `provino` reporter's own layout carries what the flags ask for: the seed (`--showSeed`, `--randomize`) and every snapshot outcome (failed, written, updated, obsolete, obsolete or removed files) in the end card, with the command that updates them, each file's snapshot outcome under its line, and its heap after its time (`--logHeapUsage`). One rule chooses it under both commands, Jest's single-file rule included: a run of one file that rule lists keeps the listing. While it draws, the process's own writes to a terminal stdout or stderr (`--pool inline`, in band) go above the footer; its terminal is put back on a throw, before a global-setup failure is printed, and on a signal nothing else handles, which is then raised again.
- d464f91: `provino jest` evaluates a package in `node_modules` again in each test file when, as it first loads in a worker, it reads a per-file global: a test hook, `jest` or `expect`, or a global the environment installed (`document`, `window`, …), as Jest evaluates node_modules per file. React Testing Library's `afterEach(cleanup)` and `screen`, `@testing-library/jest-dom`'s `expect.extend`, jest-canvas-mock, jest-styled-components, jest-extended and jest-fetch-mock now work in every file of a worker, not only the first. What a worker learns is kept in the results cache, so the next run evaluates those packages per file from its first file. A package whose own code requires `@jest/globals` (jest-mock-extended) gets Provino's module, not the real one that refuses to load. Other dialects keep one evaluation per worker.
  
  `@provino/types`: `ModulePolicy.reevaluateHookingExternals`, `Loader.watchExternalLoads`, `takeLearnedExternals` and `reevaluateExternals`, `ExternalLoadWatcher`, `SerializedLoaderConfig.reevaluate` and `fileDone.reevaluated`; `EnvironmentInstance.globalReads` and `GlobalReadWatch` (an environment's populated accessors report reads, so the worker's watch redefines none of them); `SerializedError.enumerableFields` (which of `name`, `message` and `stack` the thrown value had as its own enumerable fields, for `--json`'s `failureDetails`).
- a56ca80: `provino jest` applies `--showSeed`, `--logHeapUsage`, `--notify`, `--notifyMode` and `--detectLeaks` (and the config keys of the same names; `detectLeaks` is a project key, as in Jest); none is refused or warned about any more. The summary has a `Seed:` line before `Test Suites:` when the seed is shown (`--randomize` shows it too), a file's header ends ` (<n> MB heap size)` under `--logHeapUsage`, and `--notify` calls `node-notifier` as Jest's `NotifyReporter` does, found in the project and then in its `@jest/reporters` install (Provino has no dependency on it; without it the run ends with Jest's message and exit 1). `--detectLeaks` checks, after each file's teardown, that nothing still reaches its registry or environment, and fails a file that is held with Jest's text; a project that asks for it under isolation `none` is refused with `ORCH_BAD_OPTION`.
  
  `FileJob` gains `detectLeaks` and `logHeapUsage`, `FileResult` gains `leaks` and `heapUsedBytes`, the worker's `fileDone` gains `leaks` and `heapUsedBytes`, `FileRegistry` gains the optional `leakTargets()`, and the dialect exports `createNotifyReporter`, `loadJestNotifier` (which returns `{ notifier, icon }`), `JestNotifierMissingError` and `LEAK_MESSAGE`; `RunProjectOptions.detectLeaks` is a predicate over the projects. The text reporters' options gain `seed`.
- 3872fb2: `jest.retryTimes` runs: a failed test is retried after the rest of its describe (or at once with `retryImmediately`), as Jest does, with `waitBeforeRetry` and `logErrorsBeforeRetry`. `GlobalsHost` gains `setDefaultRetry`, and `@provino/types` the `DefaultRetry` it takes. `entireDescribe` is still refused by name. A test that already failed before it ran (a `beforeAll` error) is never retried, as Jest's. A test's `retry` option is checked when it is registered (`CORE_INVALID_ARGUMENT`), and a `g` or `y` RegExp `condition` is tested from the start each time. `CorePolicy.retry` gains `functionCondition` (`call` or `ignore-warn`) and `functionConditionWarning` (the text it warns with): Vitest's dialect keeps Vitest's outcome, a function `condition` never called, and warns once a file. `DefaultRetry` is `{ count, delay, timing?, keepEarlierErrors? }`, in the policy's words: a key it leaves out is the policy's (`retry.timing`, `retry.keepEarlierErrors`).
- 6186141: `--shard=i/n` and the timings file (T9.6). `provino jest --shard` runs the files Jest runs for each shard (Jest's sha1 split, recorded from Jest 30.5.2), and `provino run --shard` splits the path-sorted files by count. With a `provino.timings.json` (`{ "version": 1, "files": { "<path>": <ms> } }`, Bun's shape; `--timings <file>` names another) every dialect cuts contiguous runs of the path-sorted files by predicted time, a file with no time counting as the median. `--update-timings` writes each file that ran, with its time, into the file and keeps every other entry, so shards merge; `provino jest` takes `--update-timings` and `--timings` too. `RunOptions` gains `shard`, `timingsFile` and `updateTimings`; `OrchestratorPolicy.shard.fallback` is now `'sha1-slice' | 'path-slice'` (Jest and Vitest `sha1-slice`, neutral `path-slice`). The results cache's record (`FileHistory`) has room for an inputs hash, a learned tier and a coverage map, and its file version is 3.
  
  Isolation tiers (T2.11). A test file's tier is the project's, raised (never lowered) by its `@provino-isolate <none|registry|realm|process>` docblock pragma or a tier learned from an earlier run; a value that is no tier is a warning. `Loader.tierFor(testFile, sources)` takes `TierSources` and returns a `TierChoice` (the old three-argument form is gone), `WorkerKey` gains `isolation`, and a `process`-tier file runs in a worker of its own.
  
  The `provino` bin turns on Node's compile cache in `node_modules/.cache/provino/compile` (workers inherit `NODE_COMPILE_CACHE`), except under coverage.
- fe9ad4f: jest-image-snapshot runs under `provino jest`. Its `toMatchImageSnapshot` finds `this.snapshotState` as jest-snapshot 30.5's `SnapshotState`: the live `_counters` map it shares with `toMatchSnapshot`, `_updateSnapshot`, and the `added`, `matched`, `unmatched` and `updated` counts it writes back, which the totals and the Snapshot Summary now count. New images, matches, mismatches with their diff, `-u`, `--ci` and `jest.retryTimes` give what Jest 30.5.2 gives: `jest.retryTimes(n)` now also leaves jest-runtime's `Symbol.for('RETRY_TIMES')` globals (and the three options beside it) on the file's global, which the matcher reads, and a retry keeps what the matcher wrote, as Jest's does.
  
  The `snapshot` policy slice gains `contextView` (`Behaviour<SnapshotViewFactory> | null`): what a matcher sees as `this.snapshotState`. `null` (the neutral and Vitest value) is the file's state itself; the Jest dialect's is `@provino/dialect-jest/runtime`'s `jestSnapshotStateView` (with its `JestSnapshotStateView` type). `@provino/types` adds `SnapshotViewSource` (what a view is built over) and `SnapshotViewFactory`.
- a2764b2: A custom matcher that calls jest-snapshot's own matchers with its `this`, as Jest documents (`toMatchSnapshot.call(this, received, hint)`, `toMatchInlineSnapshot`, `toThrowErrorMatchingSnapshot`), runs under `provino jest`. `this.snapshotState` now carries every public member of jest-snapshot 30.5's `SnapshotState` a matcher can use: `match` (Jest's arguments and result), `fail`, `expand`, `snapshotFormat`, `snapshotPath`, `markSnapshotsAsCheckedForTest`, `getUncheckedCount` and `getUncheckedKeys`, beside the fields jest-image-snapshot reads. Before, such a matcher threw `TypeError: snapshotState.match is not a function`. An inline snapshot it takes is written at the custom matcher's call. `@provino/types` adds `SnapshotViewMatchOptions` and `SnapshotViewMatchResult`, and `SnapshotViewSource` gains the members the view is built over; `@provino/dialect-jest/runtime` adds `JestSnapshotMatchOptions`; its `match` returns `SnapshotViewMatchResult`. A snapshot taken through `match` or `fail` belongs to the running test attempt, so `jest.retryTimes` takes it back with the attempt, as Jest does.

### Patch Changes

- dbe800f: Three policy keys for the last Jest 30.5.2 differences, with nothing reading them yet: `ModulePolicy.reevaluatePatchingExternals` (a shared package that replaces a watched global or builtin export is evaluated per file; Jest `true`, neutral and Vitest `false`), `ExpectPolicy.outsideTestCounts` (`'drop'` or `'next-test'`: where the assertion counters made outside a test go; Jest `'next-test'`, neutral and Vitest `'drop'`), and `CorePolicy.boundaryTurns` gains `skippedTest`, `suiteStart`, `suiteEnd`, `runStart`, `retry`, `retryEnd` (an attempt that ends inside jest-circus's retry loop) and `retryExit`, with Jest's recorded values (`runtime/microtask-turns-*`). `LifecycleListener` and `EnvironmentInstance.onTestEvent` may return any thenable, not only a `Promise`. `ImportFile` takes an optional second argument, `evaluated`, which a loader calls as the test file's own evaluation ends; `FileRegistry.import` takes it as a third.
- 0b12a9f: `provino jest` gives a promise chain a test leaves running as many microtask turns before the next hook or test as Jest 30.5.2 does: 20 from a test's end to its `afterEach`, 21 between hooks, 67 from the last `afterEach` to the next test's `beforeEach`, 66 between tests with no hooks. jest-circus awaits its six event handlers at every event it dispatches; Provino's own code took 2 turns, so an axios interceptor chain reached its mock adapter after `afterEach` had reset it, and a react-hook-form update landed outside `act()`. `CorePolicy.boundaryTurns` (`BoundaryTurns`) holds each boundary's turns; the neutral and Vitest values are all 0.
- e1ac91d: `provino jest --projects a b` (or a config's `projects`) no longer fails with Node's `ERR_INTERNAL_ASSERTION` when the projects share a CommonJS custom `resolver`, such as `ts-jest-resolver`. The Jest dialect loads what a Jest config names as jest-util's `requireOrImportModule` does: a plain `require` (an `import()` for `.mjs`/`.mts`, or when `require` refuses an ES module), so a config, reporter, watch plugin or results processor loads once per process, and a custom resolver is loaded once per process by its real path and shared by every project, as jest-resolve's `preloadedResolvers` is. A preset is still read afresh for each project, as Jest deletes it from `require.cache` first. Before, each project imported the resolver afresh at the same time, and a second fresh load of a CommonJS file removed its entry from Node's module cache while Node was still loading the first.
  
  A resolver that throws as it loads is `JEST_CONFIG_RESOLVER_LOAD_FAILED`, with a message that names the resolver and the first line of what it threw, and what it threw as the `cause`, and `provino jest` prints that error's stack, as jest-cli does. `@provino/config` no longer exports `importConfigModule` (only `loadConfigFile` called it, and its `withoutDefault` option, which served Jest's resolver, is gone): the `provino.config.*` loader runs fresh loads of one file (by its real path) one after another, so two runs that overlap on one config can't meet the same assertion.
- c5230cd: A matched test file that declares no tests fails, as it does in Jest 30.5.2 and Vitest 5.0.5. Under `provino jest`, a helper under `__tests__`, or a file of one empty `describe`, is a `FAIL` line with "Your test suite must contain at least one test.", counts as a failed suite, ends the run with exit code 1 (also under `--passWithNoTests`, which is about finding no files), and is `failed` with that message in `--json`, where Provino reported it as passed. A file whose tests are all skipped or todo, or that `-t` left no test of, declared some, so it is unchanged. Jest's rule is that a file which loaded and has no test result reads that way whatever errors it holds (an error circus files for a hook in a `describe` with no test, a timer that throws), where a file that threw while loading, or whose environment's teardown threw after it ran (Jest's `runTest` rejects then), keeps its own error, and a file that leaks (`--detectLeaks`) and has no test still reads that way, as Jest checks the results' length before the leaks. A file the worker's runner failed this way is `fail` whatever it declared, and the unhandled error it is charged with has the new origin `runner` (`UnhandledErrorOrigin`). The neutral policy and the Vitest dialect fail such a file too, unless `--passWithNoTests` is given, which is Vitest's rule; they passed it before. The `orchestrator` policy slice gains `noTestsFile: 'fail' | 'fail-unless-pass-with-no-tests' | 'pass'` (Jest `fail`; neutral `fail-unless-pass-with-no-tests`; the Vitest dialect the same, read from its source and not yet recorded), and `file-collect-end` gains `loadFailed`, set on a file that never loaded.
- f7a629d: Fixes from the pre-merge review of the reporter host: an install's `node_modules/provino` frames and a percent-encoded checkout path are hidden from Jest's failure text; a console `warn` or `error` keeps its whole stack (a code frame and every frame outside Provino) and a `prepareStackTrace` that returns no string no longer throws in the test's call; `getLastError()` fails the run for any truthy value (`JestReporterInstance.getLastError` returns `unknown`); `onRunComplete` hears `success: false` as Jest's does; `showStatus` follows Jest's in-band rule; `default` is verbose only when a project that runs is; `summaryThreshold: null` is Jest's default; an error a reporter throws is printed when no text reporter shows it; `Test run was interrupted.` is printed in watch mode only; the `github-actions` option `silent: false` is refused by name.
- cffb867: `provino jest` prints a failed `node:assert` call as Jest 30.5.2 does. A test that fails with `assert.equal`, `strictEqual`, `deepStrictEqual`, `ok`, `notEqual`, `throws`, `doesNotThrow`, `match`, `rejects` or `fail` reads `assert.equal(received, expected)`, `Expected value to be equal to:`, the received value and a diff (jest-circus's `formatNodeAssertErrors`), where Provino printed Node's `AssertionError [ERR_ASSERTION]: …`; `failureMessages` and `failureDetails` in `--json` follow. The policy gains `core.shapeTestError` (`ShapeTestError`), a behaviour `(error, { expand })` that replaces each error attached to a test's result before it is reported (`--expand` reaches the diff of a failed `node:assert` call as it does Jest's); the Jest dialect sets it, the neutral policy leaves it `null`.
- 9a55f65: Each test file gets its own `process`, as Jest gives it: a copy of the worker's with listeners of its own and a copy of `env`, so an `exit`, `uncaughtException` or `SIGINT` listener a file (or its setup file) adds never reaches the next file in the worker and never runs at the worker's exit, a setup file that adds an `exit` listener per file no longer prints `MaxListenersExceededWarning`, and a file's `process.env` changes stay in the file. The `orchestrator` policy slice gains `processObject` (`'per-file' | 'shared'`: Jest and neutral `per-file`, Vitest `shared`), and `EnvironmentSetupContext` gains `processObject`, which `nodeEnvironment`, `jsdomEnvironment` and the Jest environment adapter read.
- 2da1a4b: `provino jest` hands a rejection Node reports after a test file's run to the process's own listeners, as Jest 30.5.2 does: jest-circus puts its error listeners on the process only while a file runs and takes the process's own off for it, so a promise chain a test leaves in a file that waits for no timer is reported after the run and goes to a listener such as the one Next.js's transformer installs, and no test fails. With no listener of the process's own, Provino still fails the test that left it (where Jest's process would die). `CorePolicy.errors.processListeners` (`alongside` neutral and Vitest, `per-file` Jest) places the listeners. Jest's `waitForUnhandledRejections` option is applied (`CorePolicy.errors.waitForUnhandledRejections`).
  
  A package Provino loads natively for a test file now loads with Node's CommonJS loader as Provino found it, so a patch code outside the test files made to it (Next.js's require hook, which next/jest's config and transformer install) no longer reaches the package's own `require`s, as jest-runtime never calls Node's loader: a jsdom file of a Next.js app no longer fails at load with `ReferenceError: Request is not defined` when the cache is empty. `ModulePolicy.nativeLoadPatches` (`apply` neutral and Vitest, `skip` Jest).
- 3a87631: `provino jest` transforms a package under `node_modules` that `transformIgnorePatterns` let through, as Jest does, when Node can't load it natively: ES module syntax, a TypeScript or JSX extension, an asset extension such as `.css` (the claiming transform runs on it, as in Jest), or a CommonJS file Node fails to parse (JSX or Flow in a React Native package). `next/jest`'s `transpilePackages`, patterns that ignore no package, and React Native's preset now work. Such a file is transformed (by the project's transformer, or by Provino's own in place of the default `babel-jest`) and loaded per test file, and a CommonJS package that requires one is loaded per test file too, so both see one copy. Any other CommonJS package the patterns let through is still loaded by Node, once per worker. Under Jest's default patterns an ES module package that Node can't load fails with Jest's `Must use import to load ES Module` text in place of Node's `ERR_MODULE_NOT_FOUND`, under Jest's conditions (not for a `.cjs` file or a `"type": "commonjs"` package, and not where Node evaluates ES modules synchronously). `transformIgnorePatterns` that are not regular expressions, alone or joined with `|`, are a config error even with no transform.
  
  `@provino/types`: `TransformClaims`, `LoaderOptions.transformClaims`, `SerializedLoaderConfig.transformClaims` and `NeutralProject.standInTransformPatterns`.
- a7d9dda: Unhandled errors raised while a test runs, or between tests, now fail the file, as in Jest. `RunEnd` gains the optional `unownedError`.
- 4935658: Watch mode loads only under `--watch` and `--watchAll`. The watch driver, Jest's watch loop, the file watcher and the watch session are one chunk of the `provino` bundle that the bin imports when one of those flags is given, so no other run reads them. `JestWatchPluginError` moved to its own module in the dialect; its export is unchanged.
- Updated dependencies [063753f]
- Updated dependencies [dbe800f]
- Updated dependencies [e79a080]
- Updated dependencies [f6e0ab6]
- Updated dependencies [73dbb1b]
- Updated dependencies [983f094]
- Updated dependencies [0b12a9f]
- Updated dependencies [7c3711a]
- Updated dependencies [4feaef4]
- Updated dependencies [a9571da]
- Updated dependencies [26ed357]
- Updated dependencies [26ed357]
- Updated dependencies [ddb10bf]
- Updated dependencies [646c3e3]
- Updated dependencies [646c3e3]
- Updated dependencies [475232b]
- Updated dependencies [5ec4d3b]
- Updated dependencies [209f097]
- Updated dependencies [3872fb2]
- Updated dependencies [14850e9]
- Updated dependencies [c5230cd]
- Updated dependencies [493ebff]
- Updated dependencies [929e910]
- Updated dependencies [09fc2b2]
- Updated dependencies [a43cb01]
- Updated dependencies [f7a629d]
- Updated dependencies [f7a629d]
- Updated dependencies [a602762]
- Updated dependencies [dd8b08f]
- Updated dependencies [e33f3ad]
- Updated dependencies [cffb867]
- Updated dependencies [9a55f65]
- Updated dependencies [2da1a4b]
- Updated dependencies [d464f91]
- Updated dependencies [133727f]
- Updated dependencies [a56ca80]
- Updated dependencies [3872fb2]
- Updated dependencies [6186141]
- Updated dependencies [fe9ad4f]
- Updated dependencies [a2764b2]
- Updated dependencies [1f0842e]
- Updated dependencies [3a87631]
- Updated dependencies [d3d0649]
- Updated dependencies [26ed357]
- Updated dependencies [4f255d8]
- Updated dependencies [a21fdff]
  - @provino/types@0.1.0-rc.0
  - @provino/policy@0.1.0-rc.0
  - @provino/core@0.1.0-rc.0
  - @provino/env-shared@0.1.0-rc.0
  - @provino/expect@0.1.0-rc.0
  - @provino/mock@0.1.0-rc.0
  - @provino/resolver@0.1.0-rc.0
  - @provino/timers@0.1.0-rc.0
