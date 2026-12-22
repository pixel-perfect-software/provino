# @provino/orchestrator

## 1.0.0-rc.1

### Patch Changes

- 665f4e8: A test file run by `provino jest` can import the test API from an installed `provino` again (`import { describe, expect, it } from 'provino'`). In 1.0.0-rc.0 it failed with `Must use import to load ES Module`, because each test file's own context refused Provino's package as it refuses any untransformed ES module.
- Updated dependencies [4f9b02a]
- Updated dependencies [15e2bf5]
- Updated dependencies [665f4e8]
  - @provino/timers@1.0.0-rc.1
  - @provino/coverage@1.0.0-rc.1
  - @provino/loader@1.0.0-rc.1
  - @provino/snapshot@1.0.0-rc.1
  - @provino/types@1.0.0-rc.1
  - @provino/config@1.0.0-rc.1
  - @provino/expect@1.0.0-rc.1
  - @provino/core@1.0.0-rc.1
  - @provino/lazy@1.0.0-rc.1
  - @provino/mock@1.0.0-rc.1
  - @provino/policy@1.0.0-rc.1
  - @provino/rpc@1.0.0-rc.1

## 1.0.0-rc.0

### Minor Changes

- 8e66090: A bail checked after each test (the native policy's `bail`, and the Vitest dialect's) now stops the files that are running when the count is reached, not only the queued ones. Each running file is cancelled: its running test's body is given up and its signal aborted, and that test and every test left in the file end skipped with the new `skipReason: 'cancelled'` (a test that already failed keeps its failure, and no retry or repeat starts). Hooks, teardowns and callbacks still run. The file then ends as usual and is reported with what it ran, so the totals, the json report and the exit code agree. A test that loops synchronously can't hear the cancel and runs to its end. Jest's bail, checked after each file, is unchanged. A file that was about to start when the count was reached is not sent at all. New: `RunFileOptions.signal` in `@provino/core` (a file's cancel, from the moment `runFile` is called) and `Pool.cancelRunning(reason)` in `@provino/orchestrator`.
- b167971: Add the `blob` reporter and `--merge-reports [dir]`. A run (each shard of a `--shard i/n` run) writes its whole result, and its raw coverage, to `blob-report/` with `--reporter blob` (`--reporters=blob` under `provino jest`; `--blob-dir` names another directory). `--merge-reports` runs no test: it plays the shards' blobs through the chosen reporters as one run, writes the merged coverage reports and checks the thresholds, and exits as one unsharded run would. It refuses a set that is missing a shard, mixes Provino versions or runs (each blob records the checkout's commit, a hash of the whole run's file list and, when set, `PROVINO_BLOB_RUN_ID`), or holds a cut-off or malformed file, and a merge with coverage off of blobs that hold coverage. `--shard`, `--timings`, `--update-timings` and `--watch` are refused beside `--merge-reports` under `provino run`, `provino jest` and `run()`. `RunInfo.shard` is now set on a sharded run (with `listHash`), so the `provino` reporter's status line on a sharded run now reads `… files · shard i/n`. The blob reporter and the merge are `@provino/reporters/blob`, loaded only when used. A coverage take handed to `RunCoverageHooks.onTake` now carries a V8 module's code only the first time the run saw it.
- 347b726: `--coverage`, `--collectTests` and `--detectOpenHandles` now work with `--watch` and `--watchAll` under `provino jest` as in Jest 30.5.2: each run collects and reports its own coverage (with `--watch`, the changed files and what their tests import) or lists its tests without running them, and `--detectOpenHandles` runs the files in band and prints no handle report, as Jest does under watch. `--coverage` and `--detectOpenHandles` (and a config's `coverage.enabled`) work under `provino run --watch`: a run of every file reports every file the coverage `include` globs match, a rerun of the files a change reached reports and checks its thresholds against the files its tests loaded, and each run prints the handles it left open.

### Patch Changes

- d6f000d: A project's Jest transformers now load once a run, in a thread of the coordinator that transforms for every worker and reads ahead in the order the files will run, instead of once in every worker. A service that stops makes the workers transform on their own, with one warning line.
- f447b25: Under `provino jest`, a project's own `testEnvironment` (a path under the root, in the config or in a `@jest-environment` docblock) is now loaded through the project's transform, as Jest loads it: the environment and the project files it requires may use TypeScript, Flow or JSX that only the transform handles. Before, it was imported as it is, so an environment that required such a file failed every test file of the project with a SyntaxError, even files whose docblock picked another environment. An environment from `node_modules`, or one written as an `.mjs` file, still loads as it is, so its stack frames are its own lines. Under `coverageProvider: 'v8'`, what the environment runs of a project file counts for no test, as under Jest. An environment's `prepare` gets a second argument, `EnvironmentPrepareContext`, whose `importProjectModule` does this.
- 088dffb: A Jest environment class (`jest-environment-jsdom`, `jest-fixed-jsdom`, a project's own) now runs a test file only in a vm context of its own, as Jest runs it, which is how `provino jest` runs every file. A `provino.config` with `dialect: 'jest'` that sets `isolation` to `none` or `registry` can no longer put one on the worker's global: a file with any `@jest-environment` docblock (`node` included, which resolves to `jest-environment-node`'s class) fails with `ORCH_BAD_ENVIRONMENT`, naming the file, the environment and the tier, and a project that names one at those tiers is refused when its config loads (`CONFIG_UNSUPPORTED`). A `runner: 'jest-light-runner'` project now ignores a `@jest-environment` docblock, as that runner does, so the file runs in the worker's Node global. `provino jest` on Jest's own runner, and native and Vitest projects, run as before.
  
  `@provino/env-shared` drops the `populateGlobal` options and the helpers only the removed Jest adapter path used (`selfReferences`, `selfReferenceAccessors`, `nodeInternalKeys`, `ownKeysOnly`, `replaceableAccessors`, `keepStatics`, `callerFileName`, `linkWindowImpl`, `linkWindowIdentity`).
- c38ab86: `provino jest` follows a project's `haste.defaultPlatform` and `haste.platforms` as Jest does: a specifier without an extension tries every module file extension with the default platform (`Button.ios.ts`), then with `native` when `platforms` lists it, then the plain file. A React Native preset's shim that re-exports its platform file (`Platform.js` requiring `./Platform`) now reaches `Platform.ios.js` instead of itself, and a package under `node_modules` that the transform takes follows the same order. A project without platforms resolves as before.
- e6d8b83: `provino jest` now honours a Jest config's `runner: 'jest-light-runner'` (and `'jest-light-runner/child-process'`): each test file is imported with Node's own `import()`, as that runner does, so packages resolve with Node's conditions and interop, a package's `"type"` decides its module format, an ES-only package with top-level await loads, test titles built from a function's source keep its text, and no test or hook times out, not even one given its own timeout (the global `jest` has no `setTimeout` there, as in that runner). Setup files run once per worker, a setup file whose default export is a function has it called, hooks a setup file registers are dropped, a snapshot serializer a setup file adds applies to every test file, and a setup file that throws fails its test file while the next file sets the worker up again, as that runner does; a watch run starts such a project's workers fresh (with `--detectOpenHandles` too; with `-i` the files run in Provino's own process, as that runner runs them in Jest's), and the shared-state warning of isolation `none` stays quiet for it. Any other custom `runner` now fails with an error that names it, for a project that runs (one left out by `--selectProjects` or `--ignoreProjects` is not checked, and `--listTests` lists its files), instead of being ignored, and the Jest config keys Provino reads but does not apply yet (`automock`, `resetModules`, `unmockedModulePathPatterns`, `errorOnDeprecated`, `sandboxInjectedGlobals`, `runtime`, a non-circus `testRunner`) now warn when a project sets them.
- 0414817: `provino jest` runs a `runner: 'jest-light-runner'` project closer to that runner. A test file's `process` is the worker's own, so an environment variable a test sets (an empty `FORCE_COLOR`) reaches Node's own colour detection. A `test.todo` runs as an empty test, with the `beforeEach` and `afterEach` hooks around it, and is reported passed. A `describe.skip` is one skipped result named after the describe, in `--json` and in the totals, however many tests it holds. And a test's console output and stream writes go straight to the process's stdout and stderr, with no console block from the reporter. Projects on Jest's own runner, and native and Vitest projects, are unchanged.
- dda2d14: Under `provino jest`, a project's own stack walk meets none of Provino's frames below its code, as it meets none of Jest's once it drops `node_modules/jest*`: a dev warning that appends the first frame it keeps ("called from …") no longer names a frame of the runner. That holds for a Provino installed from the registry, linked or vendored. The worker's `Error.stackTraceLimit` is 100, as Jest's is. Two new policy keys carry it, `ModulePolicy.stackRunnerFrames` and `OrchestratorPolicy.stackTraceLimit`; native and Vitest runs keep every frame and the process's own limit. An inline snapshot written through a custom matcher still lands where Jest writes it.
- 60ccaed: Under `provino jest`, a snapshot of a test whose name holds a line break (`\n`, `\r\n` or `\r`, from a template literal, a `test.each` row or a hint) has the key Jest 30 writes, with each break escaped, so a `.snap` written by Jest is read as Jest reads it. Before, the key held the break as it was: every such snapshot in a Jest `.snap` was reported obsolete, and the test wrote a new one, or failed with "New snapshot was not written" under `--ci`. Reading a stored key back to its test's name, which decides whether a skipped test's snapshots are obsolete, is now Jest's too. A new policy key, `SnapshotPolicy.keyToTestName`, carries that reading beside `key`; native and Vitest `.snap` keys are unchanged.
- b34eee9: Under `provino jest`, the first line of an error's stack is `<name>: <message>`, as Jest writes it: `new Error('').stack` starts `Error: ` (it was `Error`), an error whose `name` was emptied reads `Error: <message>`, and Node's own coded errors no longer carry `[ERR_X]` after their name. A new policy key carries it, `ModulePolicy.stackHeader`; native and Vitest runs keep Node's header.
- c334a43: Under `provino jest`, `jest.setTimeout(ms)` also writes `globalThis[Symbol.for('TEST_TIMEOUT_SYMBOL')]`, and each file's global carries jest-circus's state object under its own `JEST_STATE_SYMBOL` with `testTimeout` from the config, as Jest does. A library that reads the timeout from there (a property-testing integration) finds it instead of warning and keeping the default.
- 1ed4b05: `provino jest` sets `process.env.JEST_WORKER_ID` in every test file, as Jest does: `'1'` for a run in band, and for a pool the worker's number from 1 to the worker count, kept while the worker lives and taken again by the worker that replaces it. A project that detects a Jest host by this variable (a React Native styling library warns without it) no longer sees a missing one. `provino run` and the Vitest dialect set nothing.
- d941885: An assertion that lands after its test has ended (an unawaited `.resolves`/`.rejects` that settles later, or an assertion in a timer or callback the test left behind) now counts in the test running when it lands under `provino jest` and the Vitest dialect, as Jest 30.5.2 and Vitest 5.0.5 count it: that test's passing count, a failure held back for it (`expect.soft`, a matcher's `dontThrow()`), and `expect.assertions(n)`/`expect.hasAssertions()` called then all apply to it, and so does an assertion from a timer a `beforeAll`, a describe body or the module scope left. One that lands between tests reaches the next test to end under `provino jest`. With several concurrent tests running it stays in its own test, so concurrent tests never count each other's. A test's `onTestFinished` and `onTestFailed` callbacks are still its own: a soft failure there fails it. A native project keeps such an assertion out of every count. New: `ExpectPolicy.lateAssertionCounts` (`'drop' | 'running-test'`) in `@provino/types`; `Runtime.onAttemptEnd` in `@provino/core`; `StateSource.begin`, `end` and `live` and the `AttemptRun` type in `@provino/expect`.
- f6b6be1: `provino jest` runs Jest's legacy fake timers. `legacyFakeTimers: true`, in the `fakeTimers` config (with or without `enableGlobally`) or in `jest.useFakeTimers({ legacyFakeTimers: true })`, installs Jest 30.5's legacy implementation: the timer functions are mock functions, `jest.runAllImmediates` runs the immediates, and the members legacy timers lack throw Jest's errors. With `resetMocks`, legacy timers enabled for every test are installed again after each reset, as Jest does, and `jest.setTimerTickMode` under them throws Jest's TypeError whatever it is given. The implementation loads only when a project asks for it. A file transformed while fake timers are installed no longer schedules a timer on them.
- e9f7148: A Node immediate a `provino jest` file leaves pending now runs after its environment's teardown, as in Jest, instead of before it. The unused `perFileModules` field of the environment teardown report is gone.
- 7d72050: A config's `execArgv` no longer stops a threads run when Provino itself was started with a V8 flag (`node --max-old-space-size=4096 …`). A worker thread refuses V8 and process-wide flags in an explicit list, and the list a thread is given starts with the coordinator's own flags; those the thread refuses are now left out of it, with a value written as the next token (`--title provino`), since they already apply to every thread of the process. A V8 flag in the config's own `execArgv` still fails the thread's start.
- Updated dependencies [c3a230c]
- Updated dependencies [8495983]
- Updated dependencies [542f3f4]
- Updated dependencies [2158688]
- Updated dependencies [d6f000d]
- Updated dependencies [d6f000d]
- Updated dependencies [8e66090]
- Updated dependencies [2928bc3]
- Updated dependencies [4f3139c]
- Updated dependencies [b167971]
- Updated dependencies [f447b25]
- Updated dependencies [f27aa18]
- Updated dependencies [28f6ca2]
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
- Updated dependencies [40e2b69]
- Updated dependencies [79e68c8]
- Updated dependencies [be61d22]
- Updated dependencies [2e1736b]
- Updated dependencies [d4b4cc2]
- Updated dependencies [d4b4cc2]
- Updated dependencies [111164d]
- Updated dependencies [0104a9b]
- Updated dependencies [e9f7148]
- Updated dependencies [efa4b06]
- Updated dependencies [5ff51fb]
- Updated dependencies [7869515]
- Updated dependencies [c5cebc5]
- Updated dependencies [6890dab]
- Updated dependencies [d6f000d]
- Updated dependencies [3711e5d]
- Updated dependencies [845fc0f]
- Updated dependencies [a06ba3c]
- Updated dependencies [e07ddb8]
  - @provino/config@1.0.0-rc.0
  - @provino/types@1.0.0-rc.0
  - @provino/lazy@1.0.0-rc.0
  - @provino/core@1.0.0-rc.0
  - @provino/policy@1.0.0-rc.0
  - @provino/loader@1.0.0-rc.0
  - @provino/coverage@1.0.0-rc.0
  - @provino/expect@1.0.0-rc.0
  - @provino/snapshot@1.0.0-rc.0
  - @provino/timers@1.0.0-rc.0
  - @provino/mock@1.0.0-rc.0
  - @provino/rpc@1.0.0-rc.0

## 0.1.0

### Minor Changes

- 9f7b73d: The Vitest command line (`vitestCli` in `@provino/dialect-vitest/node`: Vitest 5.0.5's `parseCLI` and its checks, rebuilt) and the first of Vitest's results (`@provino/dialect-vitest/results`: `createVitestResults`, its `json` document). `provino vitest` runs a Vitest project once, as `vitest run` does, with Vitest's exit codes, `--reporter=json`, `--outputFile`, `--shard` (Vitest's split, `orchestrator.shard.fallback: 'rooted-sha1-slice'`), `--project`, `--bail`, `--passWithNoTests` and the variables Vitest's CLI sets; bare `provino` runs a Vitest project the same way. Every flag, command, reporter option and config key it does not apply is refused by name, or warned about as not applied for a config key (D183: Vitest is parked after this release).

### Patch Changes

- 4a3ad73: A dependency that Node loads itself (an ES module in `node_modules`) can import a subpath of a package with no `exports` map without its extension, as `import { NextResponse } from 'next/server'` does: the worker resolves it as `require` would. Before, the test file failed to load with "Cannot find module … Did you mean to import …?".
- 514f338: A native config takes a `define` key: compile-time replacements in the project's own modules, as a bundler's `define` makes them, so a module that reads `import.meta.env.DEV` or `process.env.NODE_ENV` runs without the runner emulating a bundler.
- b2ab699: Projects of a `provino.config.*` may share a root when their `include` globs select different files, so some files of one `src/` can run in node and others in jsdom. A run is refused (exit 2) only when a file would run in more than one project, and the message names the projects and the files. In a watch session a new file that makes an overlap fails that run, not the session.
  
  Behaviour change: projects whose roots nest (for example `.` and `packages/a`) and that both select one file used to run it twice without a word; the run is now refused, so give their `include` globs no file in common.
- 22f6272: Work a native jsdom file left queued no longer fails its last test with `window is not defined`. When the file's window is about to close, the worker runs the file's pending `setImmediate` and 0 ms `setTimeout` work while the window is still there (at most 50 turns or 50 ms), so a React commit that lands as the test ends runs, and React's scheduler still works in the next files. Then it clears the file's `setImmediate` and `setTimeout` work that is still pending, so none of it fires into the next file. Intervals and message ports are left alone, since a package shared by the worker's files may keep them. The new policy key is `orchestrator.windowFileWork` (`drain-then-cancel` for native projects, `outlives-file` for the Jest and Vitest dialects, which keep their behaviour). A timer cleared by its numeric id or through `node:timers` no longer holds up the wait, and a timeout that fired and was `refresh()`ed is still cleared. The default reporter now prints a dependency's stack frames for an error whose every frame is a dependency's or Node's, where it used to print none; where the error happened (a GitHub Actions annotation, the `provino` reporter's location) still comes from the user's own frames only.
- ad3db57: A native worker puts its timer wrappers on the global only when it runs a jsdom file. Before, every native worker wrapped `setTimeout`, `setImmediate` and their clears at start, so a project on the `node` environment paid for the wrapper on every timer call. Now the first jsdom file of a worker installs them once its window is set up, before any of its modules load, and a `node` worker keeps Node's own timer functions. Under `--pool inline` and a run in band, where the workers share one process and its packages, each worker still installs them as it starts, so work a jsdom project queues through a package a `node` project loaded first is still drained with its window. A `--detectOpenHandles` report no longer shows Provino's frames, the wrapper's included, above the project's own call, even when an installed copy of Provino other than the one collecting the handles made the frame.
- a0569b8: `provino vitest` runs a project's Vite plugins. A config with `plugins` is read through the project's own `vitest/node` (every plugin's `config` and `configResolved` hook runs), and each worker reads the config again and runs the plugins' `buildStart`, `resolveId`, `load` and `transform` hooks on the modules an `import` reaches, in Vite 8's order (`enforce`, then each hook's `order`) and with Vite's `filter` rules (an `id` glob is joined onto the root, a `code` string matches code that contains it). A virtual or `\0` module a plugin resolves and loads works, `vi.mock` of a virtual module or of a plugin's alias applies, `this.resolve` skips the calling plugin, and a normal plugin sees a TypeScript module (a `.vue` block with `lang.ts` too) after its types are taken out, as after Vite's own step. `@vitejs/plugin-vue`, `@sveltejs/vite-plugin-svelte`, `vite-tsconfig-paths` and `vite-plugin-svgr` work. A `define` key with a JSON value is a global of the worker, as Vitest sets it. `@vitejs/plugin-react` is left out (Oxc compiles JSX); a hook that needs the module graph fails with `VITE_HOOK_UNSUPPORTED`, naming the plugin, and the dev server's hooks are never called. A `require` of a module a plugin owns or transforms fails with `LOADER_MODULE_HOST_FAILED`, as does a hook that throws, naming the hook, the module and its importer. Without Vite installed the plugins and `define` are not applied, with one warning. A project without plugins loads none of this and pays nothing for it.
- ce31acb: Error and help messages no longer name internal task ids. A non-empty `plugins` or `alsoServe` says `config key "plugins" isn't supported yet`; `provino --help` no longer says that a build loads the Jest dialect's code or points at the task that builds a refused flag; and the "not implemented yet", "not supported yet" and "not applied" texts of `provino run`, `provino jest` and `provino vitest`, the loader, the environments, core, the orchestrator, coverage, the transform and the inline snapshot matchers drop their task and decision references.
- 334af48: `WatchSessionOptions.configFile`: the config file's path, a project input to the affected index (under the neutral policy a change to it selects every test) and a path the watcher reports whatever the crawl keeps.
- 519a96a: A jsdom node is an instance of the test's own `Object`, and a `DOMException` of its `Error`, as in Jest: `document.createElement('div') instanceof Object` is true under `provino jest` and in a native project. jsdom roots `EventTarget.prototype` and `DOMException.prototype` in the window's own built-ins, which the test, running in the worker's realm, doesn't share; the environment now roots them in the worker's after it puts the window on the global. The `orchestrator` policy slice gains `windowIntrinsics` (`'worker' | 'window'`: neutral and Jest `worker`, Vitest `window`), and `EnvironmentSetupContext` gains `windowIntrinsics`, which `jsdomEnvironment` and the Jest environment adapter read. Code jsdom runs inside the window (a `<script>`) now sees those nodes outside its own `Object`.
- d43672a: `provino vitest` supports `inject`: the values of the config's `test.provide` and of a global setup's `project.provide` (a global setup's value wins for a key both give) reach the tests, and an `injected: true` fixture reads its provided value over its default. Under `test.projects` every project gets the root's `test.provide` and what the root's global setup provided under its own values, whether or not it extends the root, and the root's global setup runs once, for the root. A global setup two projects list runs once for each, with that project. Each test file reads its own copy of the provided values (files share one under `isolate: false`). A value that can't be cloned is refused with Vitest's text, before any global setup runs.
- dbb0604: A failure's stack frames point at the line and column of the test file as written, as Jest's do. They used to point into the code Provino ran (the transform's output with its imports moved and rewritten, or a Jest transformer's such as `@swc/jest`), so a frame below a file's imports could be many lines off. The worker now maps every frame in a module the loader compiled through that module's source map, the first line included, and so do `--detectOpenHandles`' creating stacks and their code frames.
- beec654: `provino vitest` gains `list` (with `--json`, `--json=<file>`, `--filesOnly`, `-t`, filters and `--project`), `file:line` filters and Vitest's shuffle, each held to what Vitest 5.0.5 recorded. `list` prints the tests a collect-only run finds, as Vitest does (skipped and todo tests left out, `[project]` before a named project's lines, an empty list exits 0). A `file:line` filter runs the task on that line (a describe runs everything under it); a line no task is on fails the file and none of its tests run, a path that names no test file is Vitest's "Couldn't find file" error, and a location needs `includeTaskLocation`. `--sequence.shuffle`, `--sequence.seed` and the config keys order each suite's tests and describes with Vitest's generator (before, every file of a shuffled run failed at collection), and `sequence.shuffle.files` orders the files with it. A describe given `{ shuffle: false }` keeps its order under a shuffled run, as in Vitest, and `@provino/types` exports `ShuffleItem`, the shape a shuffle reads of the nodes it reorders. Not the same as Vitest: `list` imports each file (Vitest parses it without running it), so a test whose title is built by running code is listed under its run title.
- 8bdbeff: Provino runs tests under Yarn Plug'n'Play. Every worker failed to start there because the transform pipeline and the resolver read the Oxc packages' versions with `module.findPackageJSON`, which resolves a bare name with Node's built-in lookup and never asks Yarn's loader. They now resolve each `package.json` the way their own imports are resolved. The loader's fallback for a shared external's subpath import finds a package's `package.json` the same way. A package that stops exporting `./package.json` keeps its version in the cache key. A worker whose start fails now reports that error for each file (once, not also as an unhandled error of the run), where it used to say only "The worker finished <file> without reporting its result".
- Updated dependencies [4a3ad73]
- Updated dependencies [43cab28]
- Updated dependencies [b4b4581]
- Updated dependencies [921fde7]
- Updated dependencies [514f338]
- Updated dependencies [bb82b45]
- Updated dependencies [8660a21]
- Updated dependencies [cfb5974]
- Updated dependencies [b2ab699]
- Updated dependencies [22f6272]
- Updated dependencies [ad3db57]
- Updated dependencies [f8d64af]
- Updated dependencies [063753f]
- Updated dependencies [dbe800f]
- Updated dependencies [28c95d9]
- Updated dependencies [5a4dce2]
- Updated dependencies [a0569b8]
- Updated dependencies [9f7b73d]
- Updated dependencies [7daea04]
- Updated dependencies [c730222]
- Updated dependencies [d0821a2]
- Updated dependencies [021f020]
- Updated dependencies [6002b7a]
- Updated dependencies [26b1b86]
- Updated dependencies [ce31acb]
- Updated dependencies [ba5e5f7]
- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
- Updated dependencies [e79a080]
- Updated dependencies [f6e0ab6]
- Updated dependencies [73dbb1b]
- Updated dependencies [983f094]
- Updated dependencies [0b12a9f]
- Updated dependencies [7c3711a]
- Updated dependencies [9cf3a32]
- Updated dependencies [4feaef4]
- Updated dependencies [a9571da]
- Updated dependencies [26ed357]
- Updated dependencies [26ed357]
- Updated dependencies [ddb10bf]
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
- Updated dependencies [cf22585]
- Updated dependencies [19fa8ff]
- Updated dependencies [e33f3ad]
- Updated dependencies [cffb867]
- Updated dependencies [5e4678d]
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
- Updated dependencies [dbb0604]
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
- Updated dependencies [8bdbeff]
  - @provino/loader@0.1.0
  - @provino/policy@0.1.0
  - @provino/types@0.1.0
  - @provino/mock@0.1.0
  - @provino/config@0.1.0
  - @provino/expect@0.1.0
  - @provino/core@0.1.0
  - @provino/lazy@0.1.0
  - @provino/coverage@0.1.0
  - @provino/timers@0.1.0
  - @provino/snapshot@0.1.0
  - @provino/rpc@0.1.0

## 0.1.0-rc.17

### Patch Changes

- @provino/config@0.1.0-rc.17
  - @provino/core@0.1.0-rc.17
  - @provino/coverage@0.1.0-rc.17
  - @provino/expect@0.1.0-rc.17
  - @provino/lazy@0.1.0-rc.17
  - @provino/loader@0.1.0-rc.17
  - @provino/mock@0.1.0-rc.17
  - @provino/policy@0.1.0-rc.17
  - @provino/rpc@0.1.0-rc.17
  - @provino/snapshot@0.1.0-rc.17
  - @provino/timers@0.1.0-rc.17
  - @provino/types@0.1.0-rc.17

## 0.1.0-rc.16

### Patch Changes

- 519a96a: A jsdom node is an instance of the test's own `Object`, and a `DOMException` of its `Error`, as in Jest: `document.createElement('div') instanceof Object` is true under `provino jest` and in a native project. jsdom roots `EventTarget.prototype` and `DOMException.prototype` in the window's own built-ins, which the test, running in the worker's realm, doesn't share; the environment now roots them in the worker's after it puts the window on the global. The `orchestrator` policy slice gains `windowIntrinsics` (`'worker' | 'window'`: neutral and Jest `worker`, Vitest `window`), and `EnvironmentSetupContext` gains `windowIntrinsics`, which `jsdomEnvironment` and the Jest environment adapter read. Code jsdom runs inside the window (a `<script>`) now sees those nodes outside its own `Object`.
- 8bdbeff: Provino runs tests under Yarn Plug'n'Play. Every worker failed to start there because the transform pipeline and the resolver read the Oxc packages' versions with `module.findPackageJSON`, which resolves a bare name with Node's built-in lookup and never asks Yarn's loader. They now resolve each `package.json` the way their own imports are resolved. The loader's fallback for a shared external's subpath import finds a package's `package.json` the same way. A package that stops exporting `./package.json` keeps its version in the cache key. A worker whose start fails now reports that error for each file (once, not also as an unhandled error of the run), where it used to say only "The worker finished <file> without reporting its result".
- Updated dependencies [7a650ed]
- Updated dependencies [519a96a]
- Updated dependencies [19fa8ff]
- Updated dependencies [feb5543]
- Updated dependencies [40d09d1]
- Updated dependencies [8bdbeff]
  - @provino/types@0.1.0-rc.16
  - @provino/policy@0.1.0-rc.16
  - @provino/loader@0.1.0-rc.16
  - @provino/config@0.1.0-rc.16
  - @provino/core@0.1.0-rc.16
  - @provino/coverage@0.1.0-rc.16
  - @provino/expect@0.1.0-rc.16
  - @provino/lazy@0.1.0-rc.16
  - @provino/mock@0.1.0-rc.16
  - @provino/rpc@0.1.0-rc.16
  - @provino/snapshot@0.1.0-rc.16
  - @provino/timers@0.1.0-rc.16

## 0.1.0-rc.15

### Patch Changes

- a0569b8: `provino vitest` runs a project's Vite plugins. A config with `plugins` is read through the project's own `vitest/node` (every plugin's `config` and `configResolved` hook runs), and each worker reads the config again and runs the plugins' `buildStart`, `resolveId`, `load` and `transform` hooks on the modules an `import` reaches, in Vite 8's order (`enforce`, then each hook's `order`) and with Vite's `filter` rules (an `id` glob is joined onto the root, a `code` string matches code that contains it). A virtual or `\0` module a plugin resolves and loads works, `vi.mock` of a virtual module or of a plugin's alias applies, `this.resolve` skips the calling plugin, and a normal plugin sees a TypeScript module (a `.vue` block with `lang.ts` too) after its types are taken out, as after Vite's own step. `@vitejs/plugin-vue`, `@sveltejs/vite-plugin-svelte`, `vite-tsconfig-paths` and `vite-plugin-svgr` work. A `define` key with a JSON value is a global of the worker, as Vitest sets it. `@vitejs/plugin-react` is left out (Oxc compiles JSX); a hook that needs the module graph fails with `VITE_HOOK_UNSUPPORTED`, naming the plugin, and the dev server's hooks are never called. A `require` of a module a plugin owns or transforms fails with `LOADER_MODULE_HOST_FAILED`, as does a hook that throws, naming the hook, the module and its importer. Without Vite installed the plugins and `define` are not applied, with one warning. A project without plugins loads none of this and pays nothing for it.
- d43672a: `provino vitest` supports `inject`: the values of the config's `test.provide` and of a global setup's `project.provide` (a global setup's value wins for a key both give) reach the tests, and an `injected: true` fixture reads its provided value over its default. Under `test.projects` every project gets the root's `test.provide` and what the root's global setup provided under its own values, whether or not it extends the root, and the root's global setup runs once, for the root. A global setup two projects list runs once for each, with that project. Each test file reads its own copy of the provided values (files share one under `isolate: false`). A value that can't be cloned is refused with Vitest's text, before any global setup runs.
- beec654: `provino vitest` gains `list` (with `--json`, `--json=<file>`, `--filesOnly`, `-t`, filters and `--project`), `file:line` filters and Vitest's shuffle, each held to what Vitest 5.0.5 recorded. `list` prints the tests a collect-only run finds, as Vitest does (skipped and todo tests left out, `[project]` before a named project's lines, an empty list exits 0). A `file:line` filter runs the task on that line (a describe runs everything under it); a line no task is on fails the file and none of its tests run, a path that names no test file is Vitest's "Couldn't find file" error, and a location needs `includeTaskLocation`. `--sequence.shuffle`, `--sequence.seed` and the config keys order each suite's tests and describes with Vitest's generator (before, every file of a shuffled run failed at collection), and `sequence.shuffle.files` orders the files with it. A describe given `{ shuffle: false }` keeps its order under a shuffled run, as in Vitest, and `@provino/types` exports `ShuffleItem`, the shape a shuffle reads of the nodes it reorders. Not the same as Vitest: `list` imports each file (Vitest parses it without running it), so a test whose title is built by running code is listed under its run title.
- Updated dependencies [a0569b8]
- Updated dependencies [d43672a]
- Updated dependencies [beec654]
  - @provino/loader@0.1.0-rc.15
  - @provino/types@0.1.0-rc.15
  - @provino/config@0.1.0-rc.15
  - @provino/policy@0.1.0-rc.15
  - @provino/core@0.1.0-rc.15
  - @provino/coverage@0.1.0-rc.15
  - @provino/expect@0.1.0-rc.15
  - @provino/lazy@0.1.0-rc.15
  - @provino/mock@0.1.0-rc.15
  - @provino/rpc@0.1.0-rc.15
  - @provino/snapshot@0.1.0-rc.15
  - @provino/timers@0.1.0-rc.15

## 0.1.0-rc.14

### Patch Changes

- Updated dependencies [f8d64af]
  - @provino/policy@0.1.0-rc.14
  - @provino/loader@0.1.0-rc.14
  - @provino/config@0.1.0-rc.14
  - @provino/core@0.1.0-rc.14
  - @provino/expect@0.1.0-rc.14
  - @provino/mock@0.1.0-rc.14
  - @provino/snapshot@0.1.0-rc.14
  - @provino/timers@0.1.0-rc.14
  - @provino/coverage@0.1.0-rc.14
  - @provino/lazy@0.1.0-rc.14
  - @provino/rpc@0.1.0-rc.14
  - @provino/types@0.1.0-rc.14

## 0.1.0-rc.13

### Patch Changes

- ad3db57: A native worker puts its timer wrappers on the global only when it runs a jsdom file. Before, every native worker wrapped `setTimeout`, `setImmediate` and their clears at start, so a project on the `node` environment paid for the wrapper on every timer call. Now the first jsdom file of a worker installs them once its window is set up, before any of its modules load, and a `node` worker keeps Node's own timer functions. Under `--pool inline` and a run in band, where the workers share one process and its packages, each worker still installs them as it starts, so work a jsdom project queues through a package a `node` project loaded first is still drained with its window. A `--detectOpenHandles` report no longer shows Provino's frames, the wrapper's included, above the project's own call, even when an installed copy of Provino other than the one collecting the handles made the frame.
- Updated dependencies [ad3db57]
  - @provino/types@0.1.0-rc.13
  - @provino/config@0.1.0-rc.13
  - @provino/core@0.1.0-rc.13
  - @provino/coverage@0.1.0-rc.13
  - @provino/expect@0.1.0-rc.13
  - @provino/lazy@0.1.0-rc.13
  - @provino/loader@0.1.0-rc.13
  - @provino/mock@0.1.0-rc.13
  - @provino/policy@0.1.0-rc.13
  - @provino/rpc@0.1.0-rc.13
  - @provino/snapshot@0.1.0-rc.13
  - @provino/timers@0.1.0-rc.13

## 0.1.0-rc.12

### Patch Changes

- 22f6272: Work a native jsdom file left queued no longer fails its last test with `window is not defined`. When the file's window is about to close, the worker runs the file's pending `setImmediate` and 0 ms `setTimeout` work while the window is still there (at most 50 turns or 50 ms), so a React commit that lands as the test ends runs, and React's scheduler still works in the next files. Then it clears the file's `setImmediate` and `setTimeout` work that is still pending, so none of it fires into the next file. Intervals and message ports are left alone, since a package shared by the worker's files may keep them. The new policy key is `orchestrator.windowFileWork` (`drain-then-cancel` for native projects, `outlives-file` for the Jest and Vitest dialects, which keep their behaviour). A timer cleared by its numeric id or through `node:timers` no longer holds up the wait, and a timeout that fired and was `refresh()`ed is still cleared. The default reporter now prints a dependency's stack frames for an error whose every frame is a dependency's or Node's, where it used to print none; where the error happened (a GitHub Actions annotation, the `provino` reporter's location) still comes from the user's own frames only.
- Updated dependencies [22f6272]
  - @provino/types@0.1.0-rc.12
  - @provino/policy@0.1.0-rc.12
  - @provino/config@0.1.0-rc.12
  - @provino/core@0.1.0-rc.12
  - @provino/coverage@0.1.0-rc.12
  - @provino/expect@0.1.0-rc.12
  - @provino/lazy@0.1.0-rc.12
  - @provino/loader@0.1.0-rc.12
  - @provino/mock@0.1.0-rc.12
  - @provino/rpc@0.1.0-rc.12
  - @provino/snapshot@0.1.0-rc.12
  - @provino/timers@0.1.0-rc.12

## 0.1.0-rc.11

### Patch Changes

- 514f338: A native config takes a `define` key: compile-time replacements in the project's own modules, as a bundler's `define` makes them, so a module that reads `import.meta.env.DEV` or `process.env.NODE_ENV` runs without the runner emulating a bundler.
- b2ab699: Projects of a `provino.config.*` may share a root when their `include` globs select different files, so some files of one `src/` can run in node and others in jsdom. A run is refused (exit 2) only when a file would run in more than one project, and the message names the projects and the files. In a watch session a new file that makes an overlap fails that run, not the session.
  
  Behaviour change: projects whose roots nest (for example `.` and `packages/a`) and that both select one file used to run it twice without a word; the run is now refused, so give their `include` globs no file in common.
- Updated dependencies [514f338]
- Updated dependencies [bb82b45]
- Updated dependencies [8660a21]
- Updated dependencies [cfb5974]
- Updated dependencies [b2ab699]
  - @provino/config@0.1.0-rc.11
  - @provino/types@0.1.0-rc.11
  - @provino/loader@0.1.0-rc.11
  - @provino/expect@0.1.0-rc.11
  - @provino/policy@0.1.0-rc.11
  - @provino/core@0.1.0-rc.11
  - @provino/coverage@0.1.0-rc.11
  - @provino/lazy@0.1.0-rc.11
  - @provino/mock@0.1.0-rc.11
  - @provino/rpc@0.1.0-rc.11
  - @provino/snapshot@0.1.0-rc.11
  - @provino/timers@0.1.0-rc.11

## 0.1.0-rc.10

### Patch Changes

- 4a3ad73: A dependency that Node loads itself (an ES module in `node_modules`) can import a subpath of a package with no `exports` map without its extension, as `import { NextResponse } from 'next/server'` does: the worker resolves it as `require` would. Before, the test file failed to load with "Cannot find module … Did you mean to import …?".
- Updated dependencies [4a3ad73]
- Updated dependencies [43cab28]
- Updated dependencies [b4b4581]
- Updated dependencies [921fde7]
  - @provino/loader@0.1.0-rc.10
  - @provino/policy@0.1.0-rc.10
  - @provino/types@0.1.0-rc.10
  - @provino/mock@0.1.0-rc.10
  - @provino/config@0.1.0-rc.10
  - @provino/core@0.1.0-rc.10
  - @provino/expect@0.1.0-rc.10
  - @provino/snapshot@0.1.0-rc.10
  - @provino/timers@0.1.0-rc.10
  - @provino/coverage@0.1.0-rc.10
  - @provino/lazy@0.1.0-rc.10
  - @provino/rpc@0.1.0-rc.10

## 0.1.0-rc.9

### Patch Changes

- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
  - @provino/types@0.1.0-rc.9
  - @provino/config@0.1.0-rc.9
  - @provino/core@0.1.0-rc.9
  - @provino/coverage@0.1.0-rc.9
  - @provino/expect@0.1.0-rc.9
  - @provino/lazy@0.1.0-rc.9
  - @provino/loader@0.1.0-rc.9
  - @provino/mock@0.1.0-rc.9
  - @provino/policy@0.1.0-rc.9
  - @provino/rpc@0.1.0-rc.9
  - @provino/snapshot@0.1.0-rc.9
  - @provino/timers@0.1.0-rc.9

## 0.1.0-rc.8

### Patch Changes

- Updated dependencies [4534450]
  - @provino/types@0.1.0-rc.8
  - @provino/config@0.1.0-rc.8
  - @provino/core@0.1.0-rc.8
  - @provino/coverage@0.1.0-rc.8
  - @provino/expect@0.1.0-rc.8
  - @provino/lazy@0.1.0-rc.8
  - @provino/loader@0.1.0-rc.8
  - @provino/mock@0.1.0-rc.8
  - @provino/policy@0.1.0-rc.8
  - @provino/rpc@0.1.0-rc.8
  - @provino/snapshot@0.1.0-rc.8
  - @provino/timers@0.1.0-rc.8

## 0.1.0-rc.7

### Minor Changes

- 9f7b73d: The Vitest command line (`vitestCli` in `@provino/dialect-vitest/node`: Vitest 5.0.5's `parseCLI` and its checks, rebuilt) and the first of Vitest's results (`@provino/dialect-vitest/results`: `createVitestResults`, its `json` document). `provino vitest` runs a Vitest project once, as `vitest run` does, with Vitest's exit codes, `--reporter=json`, `--outputFile`, `--shard` (Vitest's split, `orchestrator.shard.fallback: 'rooted-sha1-slice'`), `--project`, `--bail`, `--passWithNoTests` and the variables Vitest's CLI sets; bare `provino` runs a Vitest project the same way. Every flag, command, reporter option and config key it does not apply is refused by name, or warned about as not applied for a config key (D183: Vitest is parked after this release).

### Patch Changes

- ce31acb: Error and help messages no longer name internal task ids. A non-empty `plugins` or `alsoServe` says `config key "plugins" isn't supported yet`; `provino --help` no longer says that a build loads the Jest dialect's code or points at the task that builds a refused flag; and the "not implemented yet", "not supported yet" and "not applied" texts of `provino run`, `provino jest` and `provino vitest`, the loader, the environments, core, the orchestrator, coverage, the transform and the inline snapshot matchers drop their task and decision references.
- 334af48: `WatchSessionOptions.configFile`: the config file's path, a project input to the affected index (under the neutral policy a change to it selects every test) and a path the watcher reports whatever the crawl keeps.
- Updated dependencies [28c95d9]
- Updated dependencies [5a4dce2]
- Updated dependencies [9f7b73d]
- Updated dependencies [7daea04]
- Updated dependencies [c730222]
- Updated dependencies [d0821a2]
- Updated dependencies [021f020]
- Updated dependencies [6002b7a]
- Updated dependencies [26b1b86]
- Updated dependencies [ce31acb]
- Updated dependencies [ba5e5f7]
- Updated dependencies [ecc8972]
- Updated dependencies [55de21e]
- Updated dependencies [c2970a6]
  - @provino/core@0.1.0-rc.7
  - @provino/lazy@0.1.0-rc.7
  - @provino/types@0.1.0-rc.7
  - @provino/config@0.1.0-rc.7
  - @provino/expect@0.1.0-rc.7
  - @provino/loader@0.1.0-rc.7
  - @provino/policy@0.1.0-rc.7
  - @provino/coverage@0.1.0-rc.7
  - @provino/snapshot@0.1.0-rc.7
  - @provino/mock@0.1.0-rc.7
  - @provino/rpc@0.1.0-rc.7
  - @provino/timers@0.1.0-rc.7

## 0.1.0-rc.6

### Patch Changes

- Updated dependencies [984aef2]
  - @provino/loader@0.1.0-rc.6
  - @provino/config@0.1.0-rc.6
  - @provino/core@0.1.0-rc.6
  - @provino/coverage@0.1.0-rc.6
  - @provino/expect@0.1.0-rc.6
  - @provino/lazy@0.1.0-rc.6
  - @provino/mock@0.1.0-rc.6
  - @provino/policy@0.1.0-rc.6
  - @provino/rpc@0.1.0-rc.6
  - @provino/snapshot@0.1.0-rc.6
  - @provino/timers@0.1.0-rc.6
  - @provino/types@0.1.0-rc.6

## 0.1.0-rc.5

### Patch Changes

- Updated dependencies [fb1e2ad]
  - @provino/timers@0.1.0-rc.5
  - @provino/config@0.1.0-rc.5
  - @provino/core@0.1.0-rc.5
  - @provino/coverage@0.1.0-rc.5
  - @provino/expect@0.1.0-rc.5
  - @provino/lazy@0.1.0-rc.5
  - @provino/loader@0.1.0-rc.5
  - @provino/mock@0.1.0-rc.5
  - @provino/policy@0.1.0-rc.5
  - @provino/rpc@0.1.0-rc.5
  - @provino/snapshot@0.1.0-rc.5
  - @provino/types@0.1.0-rc.5

## 0.1.0-rc.4

### Patch Changes

- Updated dependencies [ed9eb4e]
  - @provino/loader@0.1.0-rc.4
  - @provino/config@0.1.0-rc.4
  - @provino/core@0.1.0-rc.4
  - @provino/coverage@0.1.0-rc.4
  - @provino/expect@0.1.0-rc.4
  - @provino/lazy@0.1.0-rc.4
  - @provino/mock@0.1.0-rc.4
  - @provino/policy@0.1.0-rc.4
  - @provino/rpc@0.1.0-rc.4
  - @provino/snapshot@0.1.0-rc.4
  - @provino/timers@0.1.0-rc.4
  - @provino/types@0.1.0-rc.4

## 0.1.0-rc.3

### Patch Changes

- Updated dependencies [49bb02a]
  - @provino/loader@0.1.0-rc.3
  - @provino/config@0.1.0-rc.3
  - @provino/core@0.1.0-rc.3
  - @provino/coverage@0.1.0-rc.3
  - @provino/expect@0.1.0-rc.3
  - @provino/lazy@0.1.0-rc.3
  - @provino/mock@0.1.0-rc.3
  - @provino/policy@0.1.0-rc.3
  - @provino/rpc@0.1.0-rc.3
  - @provino/snapshot@0.1.0-rc.3
  - @provino/timers@0.1.0-rc.3
  - @provino/types@0.1.0-rc.3

## 0.1.0-rc.2

### Patch Changes

- Updated dependencies [d015c8e]
  - @provino/types@0.1.0-rc.2
  - @provino/config@0.1.0-rc.2
  - @provino/core@0.1.0-rc.2
  - @provino/coverage@0.1.0-rc.2
  - @provino/expect@0.1.0-rc.2
  - @provino/lazy@0.1.0-rc.2
  - @provino/loader@0.1.0-rc.2
  - @provino/mock@0.1.0-rc.2
  - @provino/policy@0.1.0-rc.2
  - @provino/rpc@0.1.0-rc.2
  - @provino/snapshot@0.1.0-rc.2
  - @provino/timers@0.1.0-rc.2

## 0.1.0-rc.1

### Patch Changes

- @provino/config@0.1.0-rc.1
  - @provino/core@0.1.0-rc.1
  - @provino/coverage@0.1.0-rc.1
  - @provino/expect@0.1.0-rc.1
  - @provino/lazy@0.1.0-rc.1
  - @provino/loader@0.1.0-rc.1
  - @provino/mock@0.1.0-rc.1
  - @provino/policy@0.1.0-rc.1
  - @provino/rpc@0.1.0-rc.1
  - @provino/snapshot@0.1.0-rc.1
  - @provino/timers@0.1.0-rc.1
  - @provino/types@0.1.0-rc.1

## 0.1.0-rc.0

### Patch Changes

- dbb0604: A failure's stack frames point at the line and column of the test file as written, as Jest's do. They used to point into the code Provino ran (the transform's output with its imports moved and rewritten, or a Jest transformer's such as `@swc/jest`), so a frame below a file's imports could be many lines off. The worker now maps every frame in a module the loader compiled through that module's source map, the first line included, and so do `--detectOpenHandles`' creating stacks and their code frames.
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
- Updated dependencies [e1ac91d]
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
- Updated dependencies [cf22585]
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
- Updated dependencies [dbb0604]
- Updated dependencies [1f0842e]
- Updated dependencies [3a87631]
- Updated dependencies [d3d0649]
- Updated dependencies [26ed357]
- Updated dependencies [4f255d8]
- Updated dependencies [a21fdff]
  - @provino/types@0.1.0-rc.0
  - @provino/policy@0.1.0-rc.0
  - @provino/config@0.1.0-rc.0
  - @provino/lazy@0.1.0-rc.0
  - @provino/loader@0.1.0-rc.0
  - @provino/core@0.1.0-rc.0
  - @provino/coverage@0.1.0-rc.0
  - @provino/expect@0.1.0-rc.0
  - @provino/mock@0.1.0-rc.0
  - @provino/rpc@0.1.0-rc.0
  - @provino/snapshot@0.1.0-rc.0
  - @provino/timers@0.1.0-rc.0
