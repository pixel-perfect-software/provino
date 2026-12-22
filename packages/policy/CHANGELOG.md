# @provino/policy

## 1.0.0-rc.1

### Patch Changes

- Updated dependencies [665f4e8]
  - @provino/types@1.0.0-rc.1

## 1.0.0-rc.0

### Patch Changes

- 2158688: `provino jest` closes a test's passing-assertion count where Jest reads it, two microtask turns into `test_done`, and checks `expect.assertions(n)` and `expect.hasAssertions()` at that same point. An assertion a promise chain makes after the test's last function returned now counts in that test, and meets those checks, when it lands as soon as it does under Jest (up to about 14 hops after a sync body, more under an environment with `handleTestEvent`). The new `boundaryTurns.assertionCountRead` and `expect.endOfTestChecks` keys keep native and Vitest projects as they were.
- e6d8b83: `provino jest` now honours a Jest config's `runner: 'jest-light-runner'` (and `'jest-light-runner/child-process'`): each test file is imported with Node's own `import()`, as that runner does, so packages resolve with Node's conditions and interop, a package's `"type"` decides its module format, an ES-only package with top-level await loads, test titles built from a function's source keep its text, and no test or hook times out, not even one given its own timeout (the global `jest` has no `setTimeout` there, as in that runner). Setup files run once per worker, a setup file whose default export is a function has it called, hooks a setup file registers are dropped, a snapshot serializer a setup file adds applies to every test file, and a setup file that throws fails its test file while the next file sets the worker up again, as that runner does; a watch run starts such a project's workers fresh (with `--detectOpenHandles` too; with `-i` the files run in Provino's own process, as that runner runs them in Jest's), and the shared-state warning of isolation `none` stays quiet for it. Any other custom `runner` now fails with an error that names it, for a project that runs (one left out by `--selectProjects` or `--ignoreProjects` is not checked, and `--listTests` lists its files), instead of being ignored, and the Jest config keys Provino reads but does not apply yet (`automock`, `resetModules`, `unmockedModulePathPatterns`, `errorOnDeprecated`, `sandboxInjectedGlobals`, `runtime`, a non-circus `testRunner`) now warn when a project sets them.
- 0414817: `provino jest` runs a `runner: 'jest-light-runner'` project closer to that runner. A test file's `process` is the worker's own, so an environment variable a test sets (an empty `FORCE_COLOR`) reaches Node's own colour detection. A `test.todo` runs as an empty test, with the `beforeEach` and `afterEach` hooks around it, and is reported passed. A `describe.skip` is one skipped result named after the describe, in `--json` and in the totals, however many tests it holds. And a test's console output and stream writes go straight to the process's stdout and stderr, with no console block from the reporter. Projects on Jest's own runner, and native and Vitest projects, are unchanged.
- dda2d14: Under `provino jest`, a project's own stack walk meets none of Provino's frames below its code, as it meets none of Jest's once it drops `node_modules/jest*`: a dev warning that appends the first frame it keeps ("called from …") no longer names a frame of the runner. That holds for a Provino installed from the registry, linked or vendored. The worker's `Error.stackTraceLimit` is 100, as Jest's is. Two new policy keys carry it, `ModulePolicy.stackRunnerFrames` and `OrchestratorPolicy.stackTraceLimit`; native and Vitest runs keep every frame and the process's own limit. An inline snapshot written through a custom matcher still lands where Jest writes it.
- 60ccaed: Under `provino jest`, a snapshot of a test whose name holds a line break (`\n`, `\r\n` or `\r`, from a template literal, a `test.each` row or a hint) has the key Jest 30 writes, with each break escaped, so a `.snap` written by Jest is read as Jest reads it. Before, the key held the break as it was: every such snapshot in a Jest `.snap` was reported obsolete, and the test wrote a new one, or failed with "New snapshot was not written" under `--ci`. Reading a stored key back to its test's name, which decides whether a skipped test's snapshots are obsolete, is now Jest's too. A new policy key, `SnapshotPolicy.keyToTestName`, carries that reading beside `key`; native and Vitest `.snap` keys are unchanged.
- b34eee9: Under `provino jest`, the first line of an error's stack is `<name>: <message>`, as Jest writes it: `new Error('').stack` starts `Error: ` (it was `Error`), an error whose `name` was emptied reads `Error: <message>`, and Node's own coded errors no longer carry `[ERR_X]` after their name. A new policy key carries it, `ModulePolicy.stackHeader`; native and Vitest runs keep Node's header.
- 1ed4b05: `provino jest` sets `process.env.JEST_WORKER_ID` in every test file, as Jest does: `'1'` for a run in band, and for a pool the worker's number from 1 to the worker count, kept while the worker lives and taken again by the worker that replaces it. A project that detects a Jest host by this variable (a React Native styling library warns without it) no longer sees a missing one. `provino run` and the Vitest dialect set nothing.
- d642848: `provino jest` runs a project written for Jest 29 without edits: the matcher aliases Jest 30 removed (`toThrowError`, `toBeCalled`, `toBeCalledTimes`, `toBeCalledWith`, `lastCalledWith`, `nthCalledWith`, `toReturn`, `toReturnTimes`, `toReturnWith`, `lastReturnedWith`, `nthReturnedWith`) work as in Jest 29, with `.not`, `.resolves` and `.rejects`, and a snapshot file whose header has Jest 29's guide link (`https://goo.gl/fbAQLP`) is read instead of failing as outdated. A run that writes the file, or `-u`, writes the current header. Jest 30 itself refuses both.
- d941885: An assertion that lands after its test has ended (an unawaited `.resolves`/`.rejects` that settles later, or an assertion in a timer or callback the test left behind) now counts in the test running when it lands under `provino jest` and the Vitest dialect, as Jest 30.5.2 and Vitest 5.0.5 count it: that test's passing count, a failure held back for it (`expect.soft`, a matcher's `dontThrow()`), and `expect.assertions(n)`/`expect.hasAssertions()` called then all apply to it, and so does an assertion from a timer a `beforeAll`, a describe body or the module scope left. One that lands between tests reaches the next test to end under `provino jest`. With several concurrent tests running it stays in its own test, so concurrent tests never count each other's. A test's `onTestFinished` and `onTestFailed` callbacks are still its own: a soft failure there fails it. A native project keeps such an assertion out of every count. New: `ExpectPolicy.lateAssertionCounts` (`'drop' | 'running-test'`) in `@provino/types`; `Runtime.onAttemptEnd` in `@provino/core`; `StateSource.begin`, `end` and `live` and the `AttemptRun` type in `@provino/expect`.
- f6b6be1: `provino jest` runs Jest's legacy fake timers. `legacyFakeTimers: true`, in the `fakeTimers` config (with or without `enableGlobally`) or in `jest.useFakeTimers({ legacyFakeTimers: true })`, installs Jest 30.5's legacy implementation: the timer functions are mock functions, `jest.runAllImmediates` runs the immediates, and the members legacy timers lack throw Jest's errors. With `resetMocks`, legacy timers enabled for every test are installed again after each reset, as Jest does, and `jest.setTimerTickMode` under them throws Jest's TypeError whatever it is given. The implementation loads only when a project asks for it. A file transformed while fake timers are installed no longer schedules a timer on them.
- efa4b06: `provino jest` runs each test file in a vm context of its own, as jest-environment-node does, so a test's `require('vm')` is Node's own and code a project runs through `vm.runInThisContext` reaches the worker's main context. There is no opt-out: no Jest config key or flag selects another tier, and a project on jest-light-runner still runs at isolation `none`. Native and Vitest projects run as before. The `vmThisContext` key is removed from the `provino/node` module policy, since nothing builds an outer context any more. A custom Jest environment with no `getVmContext` fails only its own file, with Jest's text.
- 5ff51fb: `require.resolve` of a builtin answers the name as written (`fs` stays `fs`, `node:fs` stays `node:fs`), as Node and Jest do. Under `provino jest`, `require('module')` is a class extending Node's `Module` whose `createRequire` loads through the test file's module registry (a module it loads is the one the file's own `require` gives, and a mock applies through it), and `require.resolve.paths` answers as Jest's does: `null` for a builtin, the file's directory for a relative name, else each directory up from the file's with each of `moduleDirectories`. A new `ModulePolicy.moduleBuiltin` key selects the class; native and Vitest projects keep Node's own `module`.
- 7869515: `provino jest`: a `jest.mock`, `jest.doMock` or `jest.unmock` of a bare name that has a `__mocks__` file now reaches every importer of that name, including a package whose own `require` resolves to another installed copy, as Jest keys such a call by the mock name and not by the file the caller resolves to. A name with no `__mocks__` file stays keyed by file. The new `module.rootMockKey` policy key keeps native and Vitest projects keyed by file.
- Updated dependencies [c3a230c]
- Updated dependencies [8495983]
- Updated dependencies [542f3f4]
- Updated dependencies [2158688]
- Updated dependencies [8e66090]
- Updated dependencies [2928bc3]
- Updated dependencies [4f3139c]
- Updated dependencies [b167971]
- Updated dependencies [f447b25]
- Updated dependencies [f27aa18]
- Updated dependencies [017bf4a]
- Updated dependencies [525ed98]
- Updated dependencies [088dffb]
- Updated dependencies [c38ab86]
- Updated dependencies [e6d8b83]
- Updated dependencies [0414817]
- Updated dependencies [dda2d14]
- Updated dependencies [60ccaed]
- Updated dependencies [84a4a4a]
- Updated dependencies [b34eee9]
- Updated dependencies [c334a43]
- Updated dependencies [1ed4b05]
- Updated dependencies [d642848]
- Updated dependencies [d941885]
- Updated dependencies [f6b6be1]
- Updated dependencies [be61d22]
- Updated dependencies [e9f7148]
- Updated dependencies [efa4b06]
- Updated dependencies [5ff51fb]
- Updated dependencies [7869515]
- Updated dependencies [6890dab]
- Updated dependencies [d6f000d]
- Updated dependencies [845fc0f]
  - @provino/types@1.0.0-rc.0

## 0.1.0

### Minor Changes

- ddb10bf: Coverage groundwork for `provino jest`: `@provino/types` gains `IstanbulFileCoverageData`, `SerializedCoverageConfig`, `RunCoverageOptions`, `CoverageThresholdGroup`, `CompiledModuleInfo`, `CoverageSummary.map`, `SerializedProjectConfig.coverage` and `NeutralProject.coverage`; the `coverage` worker event's `fileId` may be `null`; and the `coverage` policy slice gains `v8Conversion`, `v8HitCounts`, `istanbulVariable` and `thresholdMessages` (Jest's texts and values in `@provino/dialect-jest`). The transform pipeline takes an `instrumenter`. Nothing collects coverage yet.

### Patch Changes

- 43cab28: Under `globals: true`, a `mock()` at the top of the global `isolateModules` or `isolateModulesAsync` callback is hoisted to the top of that callback, as it is with the imported functions (`mock` itself is still imported from `provino`, and only the bare call `isolateModules(…)` counts, not `globalThis.isolateModules(…)`), instead of failing the file with `HOIST_NOT_TOP_LEVEL`. `HoistPolicy` gains the optional `globalCallbackScopes`.
- bb82b45: A native project takes `expect(value, message)` and `expect.soft(value, message)`: the message is the first line of a failure, then a blank line, then the matcher's text with the measured values. A third argument is refused as "expect() takes a value and an optional message".
- cfb5974: A native project can import an asset or a style file. `import logo from './logo.svg'` is the file's URL as a Vite dev server writes it (`/src/logo.svg`, or `/@fs/<path>` outside the project root), a `.css` or `.scss` import is an empty module, and a `*.module.css` import is an object that answers each name with itself. `?raw` imports the file's text and `?url` its URL. A `mock()` of the file still wins, so does a transform the project configures for it, and a dependency's own asset or stylesheet import works too. Projects on the Jest or Vitest dialect are unchanged.
- 22f6272: Work a native jsdom file left queued no longer fails its last test with `window is not defined`. When the file's window is about to close, the worker runs the file's pending `setImmediate` and 0 ms `setTimeout` work while the window is still there (at most 50 turns or 50 ms), so a React commit that lands as the test ends runs, and React's scheduler still works in the next files. Then it clears the file's `setImmediate` and `setTimeout` work that is still pending, so none of it fires into the next file. Intervals and message ports are left alone, since a package shared by the worker's files may keep them. The new policy key is `orchestrator.windowFileWork` (`drain-then-cancel` for native projects, `outlives-file` for the Jest and Vitest dialects, which keep their behaviour). A timer cleared by its numeric id or through `node:timers` no longer holds up the wait, and a timeout that fired and was `refresh()`ed is still cleared. The default reporter now prints a dependency's stack frames for an error whose every frame is a dependency's or Node's, where it used to print none; where the error happened (a GitHub Actions annotation, the `provino` reporter's location) still comes from the user's own frames only.
- f8d64af: A native project evaluates a `node_modules` package again in each later file of a worker when its first load read the file's window or test globals, or added or replaced a key of the global, as Jest does with its per-file registry. Before, every package Node loaded itself was shared by all the files of a worker, so `@testing-library/dom`, which builds `screen` over `document.body` as it loads, searched the first jsdom file's body from the second file on: every `screen` query failed while `within(document.body)` passed, and a React suite went red on a CI runner with fewer cores than the developer's machine. The same holds for a package that adds a key to the global as it loads (the environment's restore took it away after the first file). The first run learns which packages these are and remembers them for the next run. A package that reads and writes nothing per file stays shared by the worker.
- 021f020: Projects with no dialect now get Node's own ES module interop: a CommonJS module's default import is `module.exports`.
- 26b1b86: A native project (no dialect) with `environment: 'jsdom'` and no `isolation` now runs under `provino run`. Its default tier was `realm`, which is not built, so every file failed with "the realm tier is not implemented yet"; it is `registry` now, and the environment's exact global restore keeps a file's DOM globals from reaching the next file. `@provino/policy`'s neutral `orchestrator.isolationDefault.byEnvironment` is empty until the realm tier exists.
- ba5e5f7: Native module mocks: a project with no dialect can `import { mock, unmock, importActual } from 'provino'`. A top-level `mock(specifier, factory?)` is hoisted above the file's imports; the factory returns the module's exports as an object (or a Promise of them) and is given `importOriginal`; no factory is an automock. `HoistPolicy` gains the optional `importedCalls` (named imports that are hoisted calls themselves) and `NativeRuntimeRefs` the optional `hoist`; both are additions no existing value has to change for. `@provino/policy` exports `nativeHoistPolicy(module)` and `NATIVE_HOISTED_CALLS`.
- 519a96a: A jsdom node is an instance of the test's own `Object`, and a `DOMException` of its `Error`, as in Jest: `document.createElement('div') instanceof Object` is true under `provino jest` and in a native project. jsdom roots `EventTarget.prototype` and `DOMException.prototype` in the window's own built-ins, which the test, running in the worker's realm, doesn't share; the environment now roots them in the worker's after it puts the window on the global. The `orchestrator` policy slice gains `windowIntrinsics` (`'worker' | 'window'`: neutral and Jest `worker`, Vitest `window`), and `EnvironmentSetupContext` gains `windowIntrinsics`, which `jsdomEnvironment` and the Jest environment adapter read. Code jsdom runs inside the window (a `<script>`) now sees those nodes outside its own `Object`.
- d43672a: `provino vitest` supports `inject`: the values of the config's `test.provide` and of a global setup's `project.provide` (a global setup's value wins for a key both give) reach the tests, and an `injected: true` fixture reads its provided value over its default. Under `test.projects` every project gets the root's `test.provide` and what the root's global setup provided under its own values, whether or not it extends the root, and the root's global setup runs once, for the root. A global setup two projects list runs once for each, with that project. Each test file reads its own copy of the provided values (files share one under `isolate: false`). A value that can't be cloned is refused with Vitest's text, before any global setup runs.
- 55de21e: The policy has three new keys for the Vitest dialect: `snapshot.mismatch` (when a snapshot mismatch fails the test), `core.definitions.extendApi` (whether `test.extend` is there) and `core.definitions.messages` (the module that words a definition error). `WorkerKey` gains an optional `dialect`, and `NeutralProject` gains `importMetaEnv`. The neutral policy and the Jest dialect behave as before: a mismatch fails at the end of the test, and the Jest dialect has no `test.extend`.
- Updated dependencies [43cab28]
- Updated dependencies [921fde7]
- Updated dependencies [514f338]
- Updated dependencies [bb82b45]
- Updated dependencies [8660a21]
- Updated dependencies [cfb5974]
- Updated dependencies [22f6272]
- Updated dependencies [ad3db57]
- Updated dependencies [063753f]
- Updated dependencies [dbe800f]
- Updated dependencies [28c95d9]
- Updated dependencies [5a4dce2]
- Updated dependencies [a0569b8]
- Updated dependencies [9f7b73d]
- Updated dependencies [7daea04]
- Updated dependencies [c730222]
- Updated dependencies [ba5e5f7]
- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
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
- Updated dependencies [4534450]
- Updated dependencies [475232b]
- Updated dependencies [5ec4d3b]
- Updated dependencies [209f097]
- Updated dependencies [3872fb2]
- Updated dependencies [14850e9]
- Updated dependencies [7a650ed]
- Updated dependencies [c5230cd]
- Updated dependencies [493ebff]
- Updated dependencies [929e910]
- Updated dependencies [09fc2b2]
- Updated dependencies [a43cb01]
- Updated dependencies [f7a629d]
- Updated dependencies [f7a629d]
- Updated dependencies [d015c8e]
- Updated dependencies [a602762]
- Updated dependencies [519a96a]
- Updated dependencies [dd8b08f]
- Updated dependencies [cffb867]
- Updated dependencies [9a55f65]
- Updated dependencies [2da1a4b]
- Updated dependencies [d43672a]
- Updated dependencies [feb5543]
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
- Updated dependencies [ecc8972]
- Updated dependencies [55de21e]
- Updated dependencies [c2970a6]
- Updated dependencies [beec654]
- Updated dependencies [4f255d8]
- Updated dependencies [40d09d1]
- Updated dependencies [a21fdff]
  - @provino/types@0.1.0

## 0.1.0-rc.17

### Patch Changes

- @provino/types@0.1.0-rc.17

## 0.1.0-rc.16

### Patch Changes

- 519a96a: A jsdom node is an instance of the test's own `Object`, and a `DOMException` of its `Error`, as in Jest: `document.createElement('div') instanceof Object` is true under `provino jest` and in a native project. jsdom roots `EventTarget.prototype` and `DOMException.prototype` in the window's own built-ins, which the test, running in the worker's realm, doesn't share; the environment now roots them in the worker's after it puts the window on the global. The `orchestrator` policy slice gains `windowIntrinsics` (`'worker' | 'window'`: neutral and Jest `worker`, Vitest `window`), and `EnvironmentSetupContext` gains `windowIntrinsics`, which `jsdomEnvironment` and the Jest environment adapter read. Code jsdom runs inside the window (a `<script>`) now sees those nodes outside its own `Object`.
- Updated dependencies [7a650ed]
- Updated dependencies [519a96a]
- Updated dependencies [feb5543]
- Updated dependencies [40d09d1]
  - @provino/types@0.1.0-rc.16

## 0.1.0-rc.15

### Patch Changes

- d43672a: `provino vitest` supports `inject`: the values of the config's `test.provide` and of a global setup's `project.provide` (a global setup's value wins for a key both give) reach the tests, and an `injected: true` fixture reads its provided value over its default. Under `test.projects` every project gets the root's `test.provide` and what the root's global setup provided under its own values, whether or not it extends the root, and the root's global setup runs once, for the root. A global setup two projects list runs once for each, with that project. Each test file reads its own copy of the provided values (files share one under `isolate: false`). A value that can't be cloned is refused with Vitest's text, before any global setup runs.
- Updated dependencies [a0569b8]
- Updated dependencies [d43672a]
- Updated dependencies [beec654]
  - @provino/types@0.1.0-rc.15

## 0.1.0-rc.14

### Patch Changes

- f8d64af: A native project evaluates a `node_modules` package again in each later file of a worker when its first load read the file's window or test globals, or added or replaced a key of the global, as Jest does with its per-file registry. Before, every package Node loaded itself was shared by all the files of a worker, so `@testing-library/dom`, which builds `screen` over `document.body` as it loads, searched the first jsdom file's body from the second file on: every `screen` query failed while `within(document.body)` passed, and a React suite went red on a CI runner with fewer cores than the developer's machine. The same holds for a package that adds a key to the global as it loads (the environment's restore took it away after the first file). The first run learns which packages these are and remembers them for the next run. A package that reads and writes nothing per file stays shared by the worker.
- @provino/types@0.1.0-rc.14

## 0.1.0-rc.13

### Patch Changes

- Updated dependencies [ad3db57]
  - @provino/types@0.1.0-rc.13

## 0.1.0-rc.12

### Patch Changes

- 22f6272: Work a native jsdom file left queued no longer fails its last test with `window is not defined`. When the file's window is about to close, the worker runs the file's pending `setImmediate` and 0 ms `setTimeout` work while the window is still there (at most 50 turns or 50 ms), so a React commit that lands as the test ends runs, and React's scheduler still works in the next files. Then it clears the file's `setImmediate` and `setTimeout` work that is still pending, so none of it fires into the next file. Intervals and message ports are left alone, since a package shared by the worker's files may keep them. The new policy key is `orchestrator.windowFileWork` (`drain-then-cancel` for native projects, `outlives-file` for the Jest and Vitest dialects, which keep their behaviour). A timer cleared by its numeric id or through `node:timers` no longer holds up the wait, and a timeout that fired and was `refresh()`ed is still cleared. The default reporter now prints a dependency's stack frames for an error whose every frame is a dependency's or Node's, where it used to print none; where the error happened (a GitHub Actions annotation, the `provino` reporter's location) still comes from the user's own frames only.
- Updated dependencies [22f6272]
  - @provino/types@0.1.0-rc.12

## 0.1.0-rc.11

### Patch Changes

- bb82b45: A native project takes `expect(value, message)` and `expect.soft(value, message)`: the message is the first line of a failure, then a blank line, then the matcher's text with the measured values. A third argument is refused as "expect() takes a value and an optional message".
- cfb5974: A native project can import an asset or a style file. `import logo from './logo.svg'` is the file's URL as a Vite dev server writes it (`/src/logo.svg`, or `/@fs/<path>` outside the project root), a `.css` or `.scss` import is an empty module, and a `*.module.css` import is an object that answers each name with itself. `?raw` imports the file's text and `?url` its URL. A `mock()` of the file still wins, so does a transform the project configures for it, and a dependency's own asset or stylesheet import works too. Projects on the Jest or Vitest dialect are unchanged.
- Updated dependencies [514f338]
- Updated dependencies [bb82b45]
- Updated dependencies [8660a21]
- Updated dependencies [cfb5974]
  - @provino/types@0.1.0-rc.11

## 0.1.0-rc.10

### Patch Changes

- 43cab28: Under `globals: true`, a `mock()` at the top of the global `isolateModules` or `isolateModulesAsync` callback is hoisted to the top of that callback, as it is with the imported functions (`mock` itself is still imported from `provino`, and only the bare call `isolateModules(…)` counts, not `globalThis.isolateModules(…)`), instead of failing the file with `HOIST_NOT_TOP_LEVEL`. `HoistPolicy` gains the optional `globalCallbackScopes`.
- Updated dependencies [43cab28]
- Updated dependencies [921fde7]
  - @provino/types@0.1.0-rc.10

## 0.1.0-rc.9

### Patch Changes

- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
  - @provino/types@0.1.0-rc.9

## 0.1.0-rc.8

### Patch Changes

- Updated dependencies [4534450]
  - @provino/types@0.1.0-rc.8

## 0.1.0-rc.7

### Patch Changes

- 021f020: Projects with no dialect now get Node's own ES module interop: a CommonJS module's default import is `module.exports`.
- 26b1b86: A native project (no dialect) with `environment: 'jsdom'` and no `isolation` now runs under `provino run`. Its default tier was `realm`, which is not built, so every file failed with "the realm tier is not implemented yet"; it is `registry` now, and the environment's exact global restore keeps a file's DOM globals from reaching the next file. `@provino/policy`'s neutral `orchestrator.isolationDefault.byEnvironment` is empty until the realm tier exists.
- ba5e5f7: Native module mocks: a project with no dialect can `import { mock, unmock, importActual } from 'provino'`. A top-level `mock(specifier, factory?)` is hoisted above the file's imports; the factory returns the module's exports as an object (or a Promise of them) and is given `importOriginal`; no factory is an automock. `HoistPolicy` gains the optional `importedCalls` (named imports that are hoisted calls themselves) and `NativeRuntimeRefs` the optional `hoist`; both are additions no existing value has to change for. `@provino/policy` exports `nativeHoistPolicy(module)` and `NATIVE_HOISTED_CALLS`.
- 55de21e: The policy has three new keys for the Vitest dialect: `snapshot.mismatch` (when a snapshot mismatch fails the test), `core.definitions.extendApi` (whether `test.extend` is there) and `core.definitions.messages` (the module that words a definition error). `WorkerKey` gains an optional `dialect`, and `NeutralProject` gains `importMetaEnv`. The neutral policy and the Jest dialect behave as before: a mismatch fails at the end of the test, and the Jest dialect has no `test.extend`.
- Updated dependencies [28c95d9]
- Updated dependencies [5a4dce2]
- Updated dependencies [9f7b73d]
- Updated dependencies [7daea04]
- Updated dependencies [c730222]
- Updated dependencies [ba5e5f7]
- Updated dependencies [ecc8972]
- Updated dependencies [55de21e]
- Updated dependencies [c2970a6]
  - @provino/types@0.1.0-rc.7

## 0.1.0-rc.6

### Patch Changes

- @provino/types@0.1.0-rc.6

## 0.1.0-rc.5

### Patch Changes

- @provino/types@0.1.0-rc.5

## 0.1.0-rc.4

### Patch Changes

- @provino/types@0.1.0-rc.4

## 0.1.0-rc.3

### Patch Changes

- @provino/types@0.1.0-rc.3

## 0.1.0-rc.2

### Patch Changes

- Updated dependencies [d015c8e]
  - @provino/types@0.1.0-rc.2

## 0.1.0-rc.1

### Patch Changes

- @provino/types@0.1.0-rc.1

## 0.1.0-rc.0

### Minor Changes

- ddb10bf: Coverage groundwork for `provino jest`: `@provino/types` gains `IstanbulFileCoverageData`, `SerializedCoverageConfig`, `RunCoverageOptions`, `CoverageThresholdGroup`, `CompiledModuleInfo`, `CoverageSummary.map`, `SerializedProjectConfig.coverage` and `NeutralProject.coverage`; the `coverage` worker event's `fileId` may be `null`; and the `coverage` policy slice gains `v8Conversion`, `v8HitCounts`, `istanbulVariable` and `thresholdMessages` (Jest's texts and values in `@provino/dialect-jest`). The transform pipeline takes an `instrumenter`. Nothing collects coverage yet.

### Patch Changes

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
