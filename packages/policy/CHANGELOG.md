# @provino/policy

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
