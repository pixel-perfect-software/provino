# @provino/dialect-vitest

## 1.0.0-rc.1

### Patch Changes

- 15e2bf5: Newer versions of the packages Provino runs on: Oxc 0.163.0 (parser and transform), oxc-resolver 11.25.0, magic-string 1.5.0 and es-module-lexer 3.0.6, and, in the Jest add-on, Babel 7.29.19. A run behaves as before.
- Updated dependencies [4f9b02a]
- Updated dependencies [15e2bf5]
- Updated dependencies [665f4e8]
  - provino@1.0.0-rc.1

## 1.0.0-rc.0

### Minor Changes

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

### Patch Changes

- e6d8b83: `provino jest` now honours a Jest config's `runner: 'jest-light-runner'` (and `'jest-light-runner/child-process'`): each test file is imported with Node's own `import()`, as that runner does, so packages resolve with Node's conditions and interop, a package's `"type"` decides its module format, an ES-only package with top-level await loads, test titles built from a function's source keep its text, and no test or hook times out, not even one given its own timeout (the global `jest` has no `setTimeout` there, as in that runner). Setup files run once per worker, a setup file whose default export is a function has it called, hooks a setup file registers are dropped, a snapshot serializer a setup file adds applies to every test file, and a setup file that throws fails its test file while the next file sets the worker up again, as that runner does; a watch run starts such a project's workers fresh (with `--detectOpenHandles` too; with `-i` the files run in Provino's own process, as that runner runs them in Jest's), and the shared-state warning of isolation `none` stays quiet for it. Any other custom `runner` now fails with an error that names it, for a project that runs (one left out by `--selectProjects` or `--ignoreProjects` is not checked, and `--listTests` lists its files), instead of being ignored, and the Jest config keys Provino reads but does not apply yet (`automock`, `resetModules`, `unmockedModulePathPatterns`, `errorOnDeprecated`, `sandboxInjectedGlobals`, `runtime`, a non-circus `testRunner`) now warn when a project sets them.
- 0414817: `provino jest` runs a `runner: 'jest-light-runner'` project closer to that runner. A test file's `process` is the worker's own, so an environment variable a test sets (an empty `FORCE_COLOR`) reaches Node's own colour detection. A `test.todo` runs as an empty test, with the `beforeEach` and `afterEach` hooks around it, and is reported passed. A `describe.skip` is one skipped result named after the describe, in `--json` and in the totals, however many tests it holds. And a test's console output and stream writes go straight to the process's stdout and stderr, with no console block from the reporter. Projects on Jest's own runner, and native and Vitest projects, are unchanged.
- dda2d14: Under `provino jest`, a project's own stack walk meets none of Provino's frames below its code, as it meets none of Jest's once it drops `node_modules/jest*`: a dev warning that appends the first frame it keeps ("called from …") no longer names a frame of the runner. That holds for a Provino installed from the registry, linked or vendored. The worker's `Error.stackTraceLimit` is 100, as Jest's is. Two new policy keys carry it, `ModulePolicy.stackRunnerFrames` and `OrchestratorPolicy.stackTraceLimit`; native and Vitest runs keep every frame and the process's own limit. An inline snapshot written through a custom matcher still lands where Jest writes it.
- b34eee9: Under `provino jest`, the first line of an error's stack is `<name>: <message>`, as Jest writes it: `new Error('').stack` starts `Error: ` (it was `Error`), an error whose `name` was emptied reads `Error: <message>`, and Node's own coded errors no longer carry `[ERR_X]` after their name. A new policy key carries it, `ModulePolicy.stackHeader`; native and Vitest runs keep Node's header.
- 1ed4b05: `provino jest` sets `process.env.JEST_WORKER_ID` in every test file, as Jest does: `'1'` for a run in band, and for a pool the worker's number from 1 to the worker count, kept while the worker lives and taken again by the worker that replaces it. A project that detects a Jest host by this variable (a React Native styling library warns without it) no longer sees a missing one. `provino run` and the Vitest dialect set nothing.
- d941885: An assertion that lands after its test has ended (an unawaited `.resolves`/`.rejects` that settles later, or an assertion in a timer or callback the test left behind) now counts in the test running when it lands under `provino jest` and the Vitest dialect, as Jest 30.5.2 and Vitest 5.0.5 count it: that test's passing count, a failure held back for it (`expect.soft`, a matcher's `dontThrow()`), and `expect.assertions(n)`/`expect.hasAssertions()` called then all apply to it, and so does an assertion from a timer a `beforeAll`, a describe body or the module scope left. One that lands between tests reaches the next test to end under `provino jest`. With several concurrent tests running it stays in its own test, so concurrent tests never count each other's. A test's `onTestFinished` and `onTestFailed` callbacks are still its own: a soft failure there fails it. A native project keeps such an assertion out of every count. New: `ExpectPolicy.lateAssertionCounts` (`'drop' | 'running-test'`) in `@provino/types`; `Runtime.onAttemptEnd` in `@provino/core`; `StateSource.begin`, `end` and `live` and the `AttemptRun` type in `@provino/expect`.
- f6b6be1: `provino jest` runs Jest's legacy fake timers. `legacyFakeTimers: true`, in the `fakeTimers` config (with or without `enableGlobally`) or in `jest.useFakeTimers({ legacyFakeTimers: true })`, installs Jest 30.5's legacy implementation: the timer functions are mock functions, `jest.runAllImmediates` runs the immediates, and the members legacy timers lack throw Jest's errors. With `resetMocks`, legacy timers enabled for every test are installed again after each reset, as Jest does, and `jest.setTimerTickMode` under them throws Jest's TypeError whatever it is given. The implementation loads only when a project asks for it. A file transformed while fake timers are installed no longer schedules a timer on them.
- c1db1cb: `ModulePolicy.moduleRequire` makes a CommonJS module's `module.require` its own `require` ('own' for Jest and native projects, 'none' for Vitest), so a package that reads Node's timers through `module.require` no longer falls back to `MessageChannel` under `provino jest`.
- efa4b06: `provino jest` runs each test file in a vm context of its own, as jest-environment-node does, so a test's `require('vm')` is Node's own and code a project runs through `vm.runInThisContext` reaches the worker's main context. There is no opt-out: no Jest config key or flag selects another tier, and a project on jest-light-runner still runs at isolation `none`. Native and Vitest projects run as before. The `vmThisContext` key is removed from the `provino/node` module policy, since nothing builds an outer context any more. A custom Jest environment with no `getVmContext` fails only its own file, with Jest's text.
- 5ff51fb: `require.resolve` of a builtin answers the name as written (`fs` stays `fs`, `node:fs` stays `node:fs`), as Node and Jest do. Under `provino jest`, `require('module')` is a class extending Node's `Module` whose `createRequire` loads through the test file's module registry (a module it loads is the one the file's own `require` gives, and a mock applies through it), and `require.resolve.paths` answers as Jest's does: `null` for a builtin, the file's directory for a relative name, else each directory up from the file's with each of `moduleDirectories`. A new `ModulePolicy.moduleBuiltin` key selects the class; native and Vitest projects keep Node's own `module`.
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

- 9f7b73d: The Vitest command line (`vitestCli` in `@provino/dialect-vitest/node`: Vitest 5.0.5's `parseCLI` and its checks, rebuilt) and the first of Vitest's results (`@provino/dialect-vitest/results`: `createVitestResults`, its `json` document). `provino vitest` runs a Vitest project once, as `vitest run` does, with Vitest's exit codes, `--reporter=json`, `--outputFile`, `--shard` (Vitest's split, `orchestrator.shard.fallback: 'rooted-sha1-slice'`), `--project`, `--bail`, `--passWithNoTests` and the variables Vitest's CLI sets; bare `provino` runs a Vitest project the same way. Every flag, command, reporter option and config key it does not apply is refused by name, or warned about as not applied for a config key (D183: Vitest is parked after this release).
- e3cac0e: The dialects are add-on installs. `provino` no longer bundles `@provino/dialect-jest` or `@provino/dialect-vitest`, nor their Jest, Babel and Chai packages: install `@provino/dialect-jest` beside `provino`, at `provino`'s own version, to run `provino jest` (`pnpm add -D @provino/dialect-jest@<the provino version>`), and `@provino/dialect-vitest` for `provino vitest`. Without the add-on, or with one of another version, the command prints that install line, the version filled in, and exits 1 (`PROVINO_DIALECT_NOT_INSTALLED`, `PROVINO_DIALECT_VERSION_MISMATCH`); an add-on that runs on another copy of `provino` than the one running (a global install, `pnpm dlx`) is refused the same way, naming both (`PROVINO_DIALECT_OTHER_PROVINO`). The add-on is resolved from the project's own install, from the config's directory. `ConfigError` gains `subject`: the dialect or top-level key it refused. Each dialect names `provino` as a peer and runs on its engine through `provino/internal/*` subpaths, which are internal and promise no semver. A project that uses only `provino.config` installs nothing from Jest or Vitest.
- ddb10bf: Coverage groundwork for `provino jest`: `@provino/types` gains `IstanbulFileCoverageData`, `SerializedCoverageConfig`, `RunCoverageOptions`, `CoverageThresholdGroup`, `CompiledModuleInfo`, `CoverageSummary.map`, `SerializedProjectConfig.coverage` and `NeutralProject.coverage`; the `coverage` worker event's `fileId` may be `null`; and the `coverage` policy slice gains `v8Conversion`, `v8HitCounts`, `istanbulVariable` and `thresholdMessages` (Jest's texts and values in `@provino/dialect-jest`). The transform pipeline takes an `instrumenter`. Nothing collects coverage yet.
- 475232b: The first built packages: each ships ESM and declarations in `dist`, and its API is reported in `etc/` and checked by `pnpm hygiene`. `provino` gains the `.`, `/globals`, `/config`, `/reporters`, `/environment` and `/jest` entry points beside `/node`, and a `--version` flag.
- 3872fb2: `provino jest` runs the project's `globalSetup` and `globalTeardown` in the coordinator, as Jest does: once per distinct path, in the order Jest's sequenced list reaches the projects, then the root config's own hooks (Jest's `globalConfig.globalSetup`, with `projects`), with `(globalConfig, projectConfig)`, through the project's transform (a TypeScript file, or one babel-jest or ts-jest handles). `globalConfig.testPathPatterns` is the `TestPathPatterns` object Jest 30 passes. A hook that throws ends the run with Jest's text, class and exit code, and a thrown value that is no Error is printed as pretty-format prints it. Ctrl+C or SIGTERM stops waiting for a hook that hangs, and the second Ctrl+C does not wait for a teardown. `OrchestratorPolicy.globalSetup` gains `teardownOrder` and `failure` (a behaviour, type `GlobalSetupFailure`: `(thrown, { hook, path }) => Error`; Jest's rewrites the thrown error's message in place and keeps its class, `@provino/dialect-jest/global-setup` exports it as `globalSetupFailure` and `@provino/policy` has the neutral one), `NeutralProject` gains `globalSetupArgs` (`GlobalSetupArgs`: the reader's own `globalConfig` and `projectConfig` objects, which never cross to a worker and are not JSON), `@provino/dialect-jest/node` exports `jestRunGlobalHooks`, and each file now sends one `deps` event with the modules it loaded, as `WorkerEvent`'s `{ added, ids }`: a worker names each module path once and sends its number after that.
- 6186141: `--shard=i/n` and the timings file (T9.6). `provino jest --shard` runs the files Jest runs for each shard (Jest's sha1 split, recorded from Jest 30.5.2), and `provino run --shard` splits the path-sorted files by count. With a `provino.timings.json` (`{ "version": 1, "files": { "<path>": <ms> } }`, Bun's shape; `--timings <file>` names another) every dialect cuts contiguous runs of the path-sorted files by predicted time, a file with no time counting as the median. `--update-timings` writes each file that ran, with its time, into the file and keeps every other entry, so shards merge; `provino jest` takes `--update-timings` and `--timings` too. `RunOptions` gains `shard`, `timingsFile` and `updateTimings`; `OrchestratorPolicy.shard.fallback` is now `'sha1-slice' | 'path-slice'` (Jest and Vitest `sha1-slice`, neutral `path-slice`). The results cache's record (`FileHistory`) has room for an inputs hash, a learned tier and a coverage map, and its file version is 3.
  
  Isolation tiers (T2.11). A test file's tier is the project's, raised (never lowered) by its `@provino-isolate <none|registry|realm|process>` docblock pragma or a tier learned from an earlier run; a value that is no tier is a warning. `Loader.tierFor(testFile, sources)` takes `TierSources` and returns a `TierChoice` (the old three-argument form is gone), `WorkerKey` gains `isolation`, and a `process`-tier file runs in a worker of its own.
  
  The `provino` bin turns on Node's compile cache in `node_modules/.cache/provino/compile` (workers inherit `NODE_COMPILE_CACHE`), except under coverage.

### Patch Changes

- cfb5974: A native project can import an asset or a style file. `import logo from './logo.svg'` is the file's URL as a Vite dev server writes it (`/src/logo.svg`, or `/@fs/<path>` outside the project root), a `.css` or `.scss` import is an empty module, and a `*.module.css` import is an object that answers each name with itself. `?raw` imports the file's text and `?url` its URL. A `mock()` of the file still wins, so does a transform the project configures for it, and a dependency's own asset or stylesheet import works too. Projects on the Jest or Vitest dialect are unchanged.
- 22f6272: Work a native jsdom file left queued no longer fails its last test with `window is not defined`. When the file's window is about to close, the worker runs the file's pending `setImmediate` and 0 ms `setTimeout` work while the window is still there (at most 50 turns or 50 ms), so a React commit that lands as the test ends runs, and React's scheduler still works in the next files. Then it clears the file's `setImmediate` and `setTimeout` work that is still pending, so none of it fires into the next file. Intervals and message ports are left alone, since a package shared by the worker's files may keep them. The new policy key is `orchestrator.windowFileWork` (`drain-then-cancel` for native projects, `outlives-file` for the Jest and Vitest dialects, which keep their behaviour). A timer cleared by its numeric id or through `node:timers` no longer holds up the wait, and a timeout that fired and was `refresh()`ed is still cleared. The default reporter now prints a dependency's stack frames for an error whose every frame is a dependency's or Node's, where it used to print none; where the error happened (a GitHub Actions annotation, the `provino` reporter's location) still comes from the user's own frames only.
- dbe800f: Three policy keys for the last Jest 30.5.2 differences, with nothing reading them yet: `ModulePolicy.reevaluatePatchingExternals` (a shared package that replaces a watched global or builtin export is evaluated per file; Jest `true`, neutral and Vitest `false`), `ExpectPolicy.outsideTestCounts` (`'drop'` or `'next-test'`: where the assertion counters made outside a test go; Jest `'next-test'`, neutral and Vitest `'drop'`), and `CorePolicy.boundaryTurns` gains `skippedTest`, `suiteStart`, `suiteEnd`, `runStart`, `retry`, `retryEnd` (an attempt that ends inside jest-circus's retry loop) and `retryExit`, with Jest's recorded values (`runtime/microtask-turns-*`). `LifecycleListener` and `EnvironmentInstance.onTestEvent` may return any thenable, not only a `Promise`. `ImportFile` takes an optional second argument, `evaluated`, which a loader calls as the test file's own evaluation ends; `FileRegistry.import` takes it as a third.
- 28c95d9: Fixtures in core: `test.extend` (object, `[value, options]` and builder forms) and `test.override`, with `test`, `file` and `worker` scopes, `auto` and `injected` entries and cleanups after `afterEach`, under the neutral policy and the Vitest dialect (Vitest 5.0.5's fixture errors, word for word); the Jest dialect's `test` has neither. `LazyHost.definitions` holds each suite's definition table, which lazy values now live in.
  
  `LazyHost` now requires `definitions(suite)`: a host you implement yourself (as `@provino/lazy`'s tests do) must add it, returning one `Map` per suite handle. The policy gains `core.definitions.plainSuiteHook` (`pass-suite` for the neutral policy and Jest, `refuse-fixtures` for Vitest).
- 12a9b2b: `provino vitest` resolves a project's `environment` (the config's, `--environment`) as a file's docblock is resolved, with `vitestEnvironmentRef` (now exported from `@provino/dialect-vitest/node` too): `jsdom` over the project's own jsdom, Vitest's built-in `happy-dom` and `edge-runtime`, `vitest-environment-<name>` packages and paths. `--dom` runs every file in happy-dom, as Vitest's does. The Vitest dialect keeps `jsdom` and `happy-dom` files on the `registry` isolation tier, since Vitest sets them up on the worker's own global.
- 5a4dce2: The Vitest dialect's environments: `node`, `jsdom` (over the project's own jsdom), Vitest's built-in `happy-dom` and `edge-runtime` setups over the project's libraries, `vitest-environment-<name>` packages and paths, and the `@vitest-environment` and `@jest-environment` docblocks with their options. An externalized package that registers a hook or writes the global as it loads is evaluated again in each file, as Vitest's isolated files do.
- 1b058a4: The Vitest dialect's globals and `vi`: `vitestGlobals` builds the 19 globals Vitest injects, `vitestModuleScope` gives each module its own `vi` (Vitest 5.0.5's members, in its order) and serves `vitest`, `@vitest/expect`, `@vitest/spy` and `vitest/runtime`.
- a0569b8: `provino vitest` runs a project's Vite plugins. A config with `plugins` is read through the project's own `vitest/node` (every plugin's `config` and `configResolved` hook runs), and each worker reads the config again and runs the plugins' `buildStart`, `resolveId`, `load` and `transform` hooks on the modules an `import` reaches, in Vite 8's order (`enforce`, then each hook's `order`) and with Vite's `filter` rules (an `id` glob is joined onto the root, a `code` string matches code that contains it). A virtual or `\0` module a plugin resolves and loads works, `vi.mock` of a virtual module or of a plugin's alias applies, `this.resolve` skips the calling plugin, and a normal plugin sees a TypeScript module (a `.vue` block with `lang.ts` too) after its types are taken out, as after Vite's own step. `@vitejs/plugin-vue`, `@sveltejs/vite-plugin-svelte`, `vite-tsconfig-paths` and `vite-plugin-svgr` work. A `define` key with a JSON value is a global of the worker, as Vitest sets it. `@vitejs/plugin-react` is left out (Oxc compiles JSX); a hook that needs the module graph fails with `VITE_HOOK_UNSUPPORTED`, naming the plugin, and the dev server's hooks are never called. A `require` of a module a plugin owns or transforms fails with `LOADER_MODULE_HOST_FAILED`, as does a hook that throws, naming the hook, the module and its importer. Without Vite installed the plugins and `define` are not applied, with one warning. A project without plugins loads none of this and pays nothing for it.
- 1674b0c: `provino vitest` builds Vitest 5.0.5's `junit` and `github-actions` reporters and hosts custom reporter modules. `--reporter=junit` (or `reporters: [['junit', options]]`) writes Vitest's JUnit document, with every option of Vitest's reporter (`suiteName`, `classnameTemplate`, `titleTemplate`, `suiteNameTemplate`, `ancestorSeparator`, `includeConsoleOutput`, `addFileAttribute`, `hostname`, `stackTrace`, `stdout`, `outputFile`) and each `annotate()` as a property, to the reporter's `outputFile`, `--outputFile.junit` or `.vitest/junit/output.xml`. `--reporter=github-actions` prints Vitest's error and annotation commands and appends its job summary to `GITHUB_STEP_SUMMARY`; on GitHub Actions with no reporter named it is added beside the default, as Vitest's default list does. A reporter module (`--reporter=./my-reporter.ts`, a package name, or `reporters: [['./my-reporter.ts', options]]`) and a reporter object placed in the config get Vitest's reporter hooks in Vitest's order, with the reported test modules, suites and cases; beside `default` and `json` too. A module that fails to load ends the run with Vitest's message and its cause. Before, each of these was refused.
- c2e1bb1: `defineConfig({ dialect: 'jest' })` and `'vitest'` now type-check against the published packages. The dialects register their name on `DialectRegistry` by declaration merging, and the built declarations named `@provino/types`, which no install has, so `DialectName` was `never`. They now name `provino/config`, which exports `DialectRegistry`, `PluginRegistry` and `ProvidedContext` (augment those there). `provino`'s internal declarations no longer hold a second copy of the three.
- ce31acb: Error and help messages no longer name internal task ids. A non-empty `plugins` or `alsoServe` says `config key "plugins" isn't supported yet`; `provino --help` no longer says that a build loads the Jest dialect's code or points at the task that builds a refused flag; and the "not implemented yet", "not supported yet" and "not applied" texts of `provino run`, `provino jest` and `provino vitest`, the loader, the environments, core, the orchestrator, coverage, the transform and the inline snapshot matchers drop their task and decision references.
- c5230cd: A matched test file that declares no tests fails, as it does in Jest 30.5.2 and Vitest 5.0.5. Under `provino jest`, a helper under `__tests__`, or a file of one empty `describe`, is a `FAIL` line with "Your test suite must contain at least one test.", counts as a failed suite, ends the run with exit code 1 (also under `--passWithNoTests`, which is about finding no files), and is `failed` with that message in `--json`, where Provino reported it as passed. A file whose tests are all skipped or todo, or that `-t` left no test of, declared some, so it is unchanged. Jest's rule is that a file which loaded and has no test result reads that way whatever errors it holds (an error circus files for a hook in a `describe` with no test, a timer that throws), where a file that threw while loading, or whose environment's teardown threw after it ran (Jest's `runTest` rejects then), keeps its own error, and a file that leaks (`--detectLeaks`) and has no test still reads that way, as Jest checks the results' length before the leaks. A file the worker's runner failed this way is `fail` whatever it declared, and the unhandled error it is charged with has the new origin `runner` (`UnhandledErrorOrigin`). The neutral policy and the Vitest dialect fail such a file too, unless `--passWithNoTests` is given, which is Vitest's rule; they passed it before. The `orchestrator` policy slice gains `noTestsFile: 'fail' | 'fail-unless-pass-with-no-tests' | 'pass'` (Jest `fail`; neutral `fail-unless-pass-with-no-tests`; the Vitest dialect the same, read from its source and not yet recorded), and `file-collect-end` gains `loadFailed`, set on a file that never loaded.
- 519a96a: A jsdom node is an instance of the test's own `Object`, and a `DOMException` of its `Error`, as in Jest: `document.createElement('div') instanceof Object` is true under `provino jest` and in a native project. jsdom roots `EventTarget.prototype` and `DOMException.prototype` in the window's own built-ins, which the test, running in the worker's realm, doesn't share; the environment now roots them in the worker's after it puts the window on the global. The `orchestrator` policy slice gains `windowIntrinsics` (`'worker' | 'window'`: neutral and Jest `worker`, Vitest `window`), and `EnvironmentSetupContext` gains `windowIntrinsics`, which `jsdomEnvironment` and the Jest environment adapter read. Code jsdom runs inside the window (a `<script>`) now sees those nodes outside its own `Object`.
- 9a55f65: Each test file gets its own `process`, as Jest gives it: a copy of the worker's with listeners of its own and a copy of `env`, so an `exit`, `uncaughtException` or `SIGINT` listener a file (or its setup file) adds never reaches the next file in the worker and never runs at the worker's exit, a setup file that adds an `exit` listener per file no longer prints `MaxListenersExceededWarning`, and a file's `process.env` changes stay in the file. The `orchestrator` policy slice gains `processObject` (`'per-file' | 'shared'`: Jest and neutral `per-file`, Vitest `shared`), and `EnvironmentSetupContext` gains `processObject`, which `nodeEnvironment`, `jsdomEnvironment` and the Jest environment adapter read.
- d43672a: `provino vitest` supports `inject`: the values of the config's `test.provide` and of a global setup's `project.provide` (a global setup's value wins for a key both give) reach the tests, and an `injected: true` fixture reads its provided value over its default. Under `test.projects` every project gets the root's `test.provide` and what the root's global setup provided under its own values, whether or not it extends the root, and the root's global setup runs once, for the root. A global setup two projects list runs once for each, with that project. Each test file reads its own copy of the provided values (files share one under `isolate: false`). A value that can't be cloned is refused with Vitest's text, before any global setup runs.
- 30b872f: The Vite bridge and plugin host. `@provino/dialect-vitest/vite-bridge` runs the project's own `vitest/node` `resolveConfig` when a Vitest config has plugins (every plugin's `config` and `configResolved` hook runs) and reads `test`, the JSX settings, the defines and the user's plugins, with a version and a code hash each; without Vite installed it warns once and skips the plugins. `@provino/transform/vite` hosts those plugins' `buildStart`, `resolveId`, `load` and `transform` hooks with a plugin context (`parse`, `resolve`, `warn`, `error`, `addWatchFile`, `getCombinedSourcemap`, `environment`); `\0` and query ids are virtual modules the host owns, `@vitejs/plugin-react` is skipped, and a dev-server hook or `this.getModuleInfo` fails with `VITE_HOOK_UNSUPPORTED` naming the plugin. `vite` is an optional peer of `@provino/transform`. `provino vitest` itself is still not available.
- ecc8972: The Vitest config reader: `@provino/dialect-vitest/node` finds `vitest.config.*` or `vite.config.*`, imports it natively (`vitest/config` is served by a stand-in, so reading a config loads neither Vitest nor Vite), applies `test` over Vitest's defaults and the command line over the file, resolves `test.projects` and the `.env*` files, and returns neutral projects; a config with plugins is marked for the Vite bridge. `@provino/resolver` gains `viteAliasMapper` (a `@provino/resolver/vite-alias` subpath), Vite's `resolve.alias` rule, and `@provino/types` gains `NeutralProject.mappers`, which carries it. Bare `provino` now detects a `vite.config.*` with a `test` key as a Vitest project. `provino vitest` itself is still not available.
- c2970a6: The Vitest dialect has its own `expect`: `@vitest/expect` 5.0.5's matchers (aliases, sinon-chai's names, `toSatisfy` and `toBeOneOf` included) over Provino's front end, failing with Chai's `AssertionError` and Vitest's messages and diff, with Chai loaded only on a failure or a Chai assertion (`expect(x).to.equal(1)`), `expect(value, message)`, and equality that judges values from another realm by their class. `ExpectTable` gains `assertionError`, `chain` and `equals` for it, its `messages` may leave the engine's own policy words out (`ExpectTableMessages`), `ExpectPolicy` gains `settlementCheck` and `messageArgument`, and A Vitest failure carries Vitest's diff (`SerializedError.diff` is now that text, and the dialect's `core.shapeTestError` adds it where an error has none). `SnapshotPolicy.mismatch: 'throw'` makes a snapshot that differs throw at the call, as Vitest's does. `@provino/expect` exports `policyMessages`, the one copy of the words for its async and counting policies.
- beec654: `provino vitest` gains `list` (with `--json`, `--json=<file>`, `--filesOnly`, `-t`, filters and `--project`), `file:line` filters and Vitest's shuffle, each held to what Vitest 5.0.5 recorded. `list` prints the tests a collect-only run finds, as Vitest does (skipped and todo tests left out, `[project]` before a named project's lines, an empty list exits 0). A `file:line` filter runs the task on that line (a describe runs everything under it); a line no task is on fails the file and none of its tests run, a path that names no test file is Vitest's "Couldn't find file" error, and a location needs `includeTaskLocation`. `--sequence.shuffle`, `--sequence.seed` and the config keys order each suite's tests and describes with Vitest's generator (before, every file of a shuffled run failed at collection), and `sequence.shuffle.files` orders the files with it. A describe given `{ shuffle: false }` keeps its order under a shuffled run, as in Vitest, and `@provino/types` exports `ShuffleItem`, the shape a shuffle reads of the nodes it reorders. Not the same as Vitest: `list` imports each file (Vitest parses it without running it), so a test whose title is built by running code is listed under its run title.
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

- a0569b8: `provino vitest` runs a project's Vite plugins. A config with `plugins` is read through the project's own `vitest/node` (every plugin's `config` and `configResolved` hook runs), and each worker reads the config again and runs the plugins' `buildStart`, `resolveId`, `load` and `transform` hooks on the modules an `import` reaches, in Vite 8's order (`enforce`, then each hook's `order`) and with Vite's `filter` rules (an `id` glob is joined onto the root, a `code` string matches code that contains it). A virtual or `\0` module a plugin resolves and loads works, `vi.mock` of a virtual module or of a plugin's alias applies, `this.resolve` skips the calling plugin, and a normal plugin sees a TypeScript module (a `.vue` block with `lang.ts` too) after its types are taken out, as after Vite's own step. `@vitejs/plugin-vue`, `@sveltejs/vite-plugin-svelte`, `vite-tsconfig-paths` and `vite-plugin-svgr` work. A `define` key with a JSON value is a global of the worker, as Vitest sets it. `@vitejs/plugin-react` is left out (Oxc compiles JSX); a hook that needs the module graph fails with `VITE_HOOK_UNSUPPORTED`, naming the plugin, and the dev server's hooks are never called. A `require` of a module a plugin owns or transforms fails with `LOADER_MODULE_HOST_FAILED`, as does a hook that throws, naming the hook, the module and its importer. Without Vite installed the plugins and `define` are not applied, with one warning. A project without plugins loads none of this and pays nothing for it.
- 1674b0c: `provino vitest` builds Vitest 5.0.5's `junit` and `github-actions` reporters and hosts custom reporter modules. `--reporter=junit` (or `reporters: [['junit', options]]`) writes Vitest's JUnit document, with every option of Vitest's reporter (`suiteName`, `classnameTemplate`, `titleTemplate`, `suiteNameTemplate`, `ancestorSeparator`, `includeConsoleOutput`, `addFileAttribute`, `hostname`, `stackTrace`, `stdout`, `outputFile`) and each `annotate()` as a property, to the reporter's `outputFile`, `--outputFile.junit` or `.vitest/junit/output.xml`. `--reporter=github-actions` prints Vitest's error and annotation commands and appends its job summary to `GITHUB_STEP_SUMMARY`; on GitHub Actions with no reporter named it is added beside the default, as Vitest's default list does. A reporter module (`--reporter=./my-reporter.ts`, a package name, or `reporters: [['./my-reporter.ts', options]]`) and a reporter object placed in the config get Vitest's reporter hooks in Vitest's order, with the reported test modules, suites and cases; beside `default` and `json` too. A module that fails to load ends the run with Vitest's message and its cause. Before, each of these was refused.
- d43672a: `provino vitest` supports `inject`: the values of the config's `test.provide` and of a global setup's `project.provide` (a global setup's value wins for a key both give) reach the tests, and an `injected: true` fixture reads its provided value over its default. Under `test.projects` every project gets the root's `test.provide` and what the root's global setup provided under its own values, whether or not it extends the root, and the root's global setup runs once, for the root. A global setup two projects list runs once for each, with that project. Each test file reads its own copy of the provided values (files share one under `isolate: false`). A value that can't be cloned is refused with Vitest's text, before any global setup runs.
- beec654: `provino vitest` gains `list` (with `--json`, `--json=<file>`, `--filesOnly`, `-t`, filters and `--project`), `file:line` filters and Vitest's shuffle, each held to what Vitest 5.0.5 recorded. `list` prints the tests a collect-only run finds, as Vitest does (skipped and todo tests left out, `[project]` before a named project's lines, an empty list exits 0). A `file:line` filter runs the task on that line (a describe runs everything under it); a line no task is on fails the file and none of its tests run, a path that names no test file is Vitest's "Couldn't find file" error, and a location needs `includeTaskLocation`. `--sequence.shuffle`, `--sequence.seed` and the config keys order each suite's tests and describes with Vitest's generator (before, every file of a shuffled run failed at collection), and `sequence.shuffle.files` orders the files with it. A describe given `{ shuffle: false }` keeps its order under a shuffled run, as in Vitest, and `@provino/types` exports `ShuffleItem`, the shape a shuffle reads of the nodes it reorders. Not the same as Vitest: `list` imports each file (Vitest parses it without running it), so a test whose title is built by running code is listed under its run title.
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

- cfb5974: A native project can import an asset or a style file. `import logo from './logo.svg'` is the file's URL as a Vite dev server writes it (`/src/logo.svg`, or `/@fs/<path>` outside the project root), a `.css` or `.scss` import is an empty module, and a `*.module.css` import is an object that answers each name with itself. `?raw` imports the file's text and `?url` its URL. A `mock()` of the file still wins, so does a transform the project configures for it, and a dependency's own asset or stylesheet import works too. Projects on the Jest or Vitest dialect are unchanged.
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

- 9f7b73d: The Vitest command line (`vitestCli` in `@provino/dialect-vitest/node`: Vitest 5.0.5's `parseCLI` and its checks, rebuilt) and the first of Vitest's results (`@provino/dialect-vitest/results`: `createVitestResults`, its `json` document). `provino vitest` runs a Vitest project once, as `vitest run` does, with Vitest's exit codes, `--reporter=json`, `--outputFile`, `--shard` (Vitest's split, `orchestrator.shard.fallback: 'rooted-sha1-slice'`), `--project`, `--bail`, `--passWithNoTests` and the variables Vitest's CLI sets; bare `provino` runs a Vitest project the same way. Every flag, command, reporter option and config key it does not apply is refused by name, or warned about as not applied for a config key (D183: Vitest is parked after this release).
- e3cac0e: The dialects are add-on installs. `provino` no longer bundles `@provino/dialect-jest` or `@provino/dialect-vitest`, nor their Jest, Babel and Chai packages: install `@provino/dialect-jest` beside `provino`, at `provino`'s own version, to run `provino jest` (`pnpm add -D @provino/dialect-jest@<the provino version>`), and `@provino/dialect-vitest` for `provino vitest`. Without the add-on, or with one of another version, the command prints that install line, the version filled in, and exits 1 (`PROVINO_DIALECT_NOT_INSTALLED`, `PROVINO_DIALECT_VERSION_MISMATCH`); an add-on that runs on another copy of `provino` than the one running (a global install, `pnpm dlx`) is refused the same way, naming both (`PROVINO_DIALECT_OTHER_PROVINO`). The add-on is resolved from the project's own install, from the config's directory. `ConfigError` gains `subject`: the dialect or top-level key it refused. Each dialect names `provino` as a peer and runs on its engine through `provino/internal/*` subpaths, which are internal and promise no semver. A project that uses only `provino.config` installs nothing from Jest or Vitest.

### Patch Changes

- 28c95d9: Fixtures in core: `test.extend` (object, `[value, options]` and builder forms) and `test.override`, with `test`, `file` and `worker` scopes, `auto` and `injected` entries and cleanups after `afterEach`, under the neutral policy and the Vitest dialect (Vitest 5.0.5's fixture errors, word for word); the Jest dialect's `test` has neither. `LazyHost.definitions` holds each suite's definition table, which lazy values now live in.
  
  `LazyHost` now requires `definitions(suite)`: a host you implement yourself (as `@provino/lazy`'s tests do) must add it, returning one `Map` per suite handle. The policy gains `core.definitions.plainSuiteHook` (`pass-suite` for the neutral policy and Jest, `refuse-fixtures` for Vitest).
- 12a9b2b: `provino vitest` resolves a project's `environment` (the config's, `--environment`) as a file's docblock is resolved, with `vitestEnvironmentRef` (now exported from `@provino/dialect-vitest/node` too): `jsdom` over the project's own jsdom, Vitest's built-in `happy-dom` and `edge-runtime`, `vitest-environment-<name>` packages and paths. `--dom` runs every file in happy-dom, as Vitest's does. The Vitest dialect keeps `jsdom` and `happy-dom` files on the `registry` isolation tier, since Vitest sets them up on the worker's own global.
- 5a4dce2: The Vitest dialect's environments: `node`, `jsdom` (over the project's own jsdom), Vitest's built-in `happy-dom` and `edge-runtime` setups over the project's libraries, `vitest-environment-<name>` packages and paths, and the `@vitest-environment` and `@jest-environment` docblocks with their options. An externalized package that registers a hook or writes the global as it loads is evaluated again in each file, as Vitest's isolated files do.
- 1b058a4: The Vitest dialect's globals and `vi`: `vitestGlobals` builds the 19 globals Vitest injects, `vitestModuleScope` gives each module its own `vi` (Vitest 5.0.5's members, in its order) and serves `vitest`, `@vitest/expect`, `@vitest/spy` and `vitest/runtime`.
- c2e1bb1: `defineConfig({ dialect: 'jest' })` and `'vitest'` now type-check against the published packages. The dialects register their name on `DialectRegistry` by declaration merging, and the built declarations named `@provino/types`, which no install has, so `DialectName` was `never`. They now name `provino/config`, which exports `DialectRegistry`, `PluginRegistry` and `ProvidedContext` (augment those there). `provino`'s internal declarations no longer hold a second copy of the three.
- ce31acb: Error and help messages no longer name internal task ids. A non-empty `plugins` or `alsoServe` says `config key "plugins" isn't supported yet`; `provino --help` no longer says that a build loads the Jest dialect's code or points at the task that builds a refused flag; and the "not implemented yet", "not supported yet" and "not applied" texts of `provino run`, `provino jest` and `provino vitest`, the loader, the environments, core, the orchestrator, coverage, the transform and the inline snapshot matchers drop their task and decision references.
- 30b872f: The Vite bridge and plugin host. `@provino/dialect-vitest/vite-bridge` runs the project's own `vitest/node` `resolveConfig` when a Vitest config has plugins (every plugin's `config` and `configResolved` hook runs) and reads `test`, the JSX settings, the defines and the user's plugins, with a version and a code hash each; without Vite installed it warns once and skips the plugins. `@provino/transform/vite` hosts those plugins' `buildStart`, `resolveId`, `load` and `transform` hooks with a plugin context (`parse`, `resolve`, `warn`, `error`, `addWatchFile`, `getCombinedSourcemap`, `environment`); `\0` and query ids are virtual modules the host owns, `@vitejs/plugin-react` is skipped, and a dev-server hook or `this.getModuleInfo` fails with `VITE_HOOK_UNSUPPORTED` naming the plugin. `vite` is an optional peer of `@provino/transform`. `provino vitest` itself is still not available.
- ecc8972: The Vitest config reader: `@provino/dialect-vitest/node` finds `vitest.config.*` or `vite.config.*`, imports it natively (`vitest/config` is served by a stand-in, so reading a config loads neither Vitest nor Vite), applies `test` over Vitest's defaults and the command line over the file, resolves `test.projects` and the `.env*` files, and returns neutral projects; a config with plugins is marked for the Vite bridge. `@provino/resolver` gains `viteAliasMapper` (a `@provino/resolver/vite-alias` subpath), Vite's `resolve.alias` rule, and `@provino/types` gains `NeutralProject.mappers`, which carries it. Bare `provino` now detects a `vite.config.*` with a `test` key as a Vitest project. `provino vitest` itself is still not available.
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

- @provino/policy@0.1.0-rc.6
  - @provino/types@0.1.0-rc.6

## 0.1.0-rc.5

### Patch Changes

- @provino/policy@0.1.0-rc.5
  - @provino/types@0.1.0-rc.5

## 0.1.0-rc.4

### Patch Changes

- @provino/policy@0.1.0-rc.4
  - @provino/types@0.1.0-rc.4

## 0.1.0-rc.3

### Patch Changes

- @provino/policy@0.1.0-rc.3
  - @provino/types@0.1.0-rc.3

## 0.1.0-rc.2

### Patch Changes

- Updated dependencies [d015c8e]
  - @provino/types@0.1.0-rc.2
  - @provino/policy@0.1.0-rc.2

## 0.1.0-rc.1

### Patch Changes

- @provino/policy@0.1.0-rc.1
  - @provino/types@0.1.0-rc.1

## 0.1.0-rc.0

### Minor Changes

- ddb10bf: Coverage groundwork for `provino jest`: `@provino/types` gains `IstanbulFileCoverageData`, `SerializedCoverageConfig`, `RunCoverageOptions`, `CoverageThresholdGroup`, `CompiledModuleInfo`, `CoverageSummary.map`, `SerializedProjectConfig.coverage` and `NeutralProject.coverage`; the `coverage` worker event's `fileId` may be `null`; and the `coverage` policy slice gains `v8Conversion`, `v8HitCounts`, `istanbulVariable` and `thresholdMessages` (Jest's texts and values in `@provino/dialect-jest`). The transform pipeline takes an `instrumenter`. Nothing collects coverage yet.
- 475232b: The first built packages: each ships ESM and declarations in `dist`, and its API is reported in `etc/` and checked by `pnpm hygiene`. `provino` gains the `.`, `/globals`, `/config`, `/reporters`, `/environment` and `/jest` entry points beside `/node`, and a `--version` flag.
- 3872fb2: `provino jest` runs the project's `globalSetup` and `globalTeardown` in the coordinator, as Jest does: once per distinct path, in the order Jest's sequenced list reaches the projects, then the root config's own hooks (Jest's `globalConfig.globalSetup`, with `projects`), with `(globalConfig, projectConfig)`, through the project's transform (a TypeScript file, or one babel-jest or ts-jest handles). `globalConfig.testPathPatterns` is the `TestPathPatterns` object Jest 30 passes. A hook that throws ends the run with Jest's text, class and exit code, and a thrown value that is no Error is printed as pretty-format prints it. Ctrl+C or SIGTERM stops waiting for a hook that hangs, and the second Ctrl+C does not wait for a teardown. `OrchestratorPolicy.globalSetup` gains `teardownOrder` and `failure` (a behaviour, type `GlobalSetupFailure`: `(thrown, { hook, path }) => Error`; Jest's rewrites the thrown error's message in place and keeps its class, `@provino/dialect-jest/global-setup` exports it as `globalSetupFailure` and `@provino/policy` has the neutral one), `NeutralProject` gains `globalSetupArgs` (`GlobalSetupArgs`: the reader's own `globalConfig` and `projectConfig` objects, which never cross to a worker and are not JSON), `@provino/dialect-jest/node` exports `jestRunGlobalHooks`, and each file now sends one `deps` event with the modules it loaded, as `WorkerEvent`'s `{ added, ids }`: a worker names each module path once and sends its number after that.
- 6186141: `--shard=i/n` and the timings file (T9.6). `provino jest --shard` runs the files Jest runs for each shard (Jest's sha1 split, recorded from Jest 30.5.2), and `provino run --shard` splits the path-sorted files by count. With a `provino.timings.json` (`{ "version": 1, "files": { "<path>": <ms> } }`, Bun's shape; `--timings <file>` names another) every dialect cuts contiguous runs of the path-sorted files by predicted time, a file with no time counting as the median. `--update-timings` writes each file that ran, with its time, into the file and keeps every other entry, so shards merge; `provino jest` takes `--update-timings` and `--timings` too. `RunOptions` gains `shard`, `timingsFile` and `updateTimings`; `OrchestratorPolicy.shard.fallback` is now `'sha1-slice' | 'path-slice'` (Jest and Vitest `sha1-slice`, neutral `path-slice`). The results cache's record (`FileHistory`) has room for an inputs hash, a learned tier and a coverage map, and its file version is 3.
  
  Isolation tiers (T2.11). A test file's tier is the project's, raised (never lowered) by its `@provino-isolate <none|registry|realm|process>` docblock pragma or a tier learned from an earlier run; a value that is no tier is a warning. `Loader.tierFor(testFile, sources)` takes `TierSources` and returns a `TierChoice` (the old three-argument form is gone), `WorkerKey` gains `isolation`, and a `process`-tier file runs in a worker of its own.
  
  The `provino` bin turns on Node's compile cache in `node_modules/.cache/provino/compile` (workers inherit `NODE_COMPILE_CACHE`), except under coverage.

### Patch Changes

- dbe800f: Three policy keys for the last Jest 30.5.2 differences, with nothing reading them yet: `ModulePolicy.reevaluatePatchingExternals` (a shared package that replaces a watched global or builtin export is evaluated per file; Jest `true`, neutral and Vitest `false`), `ExpectPolicy.outsideTestCounts` (`'drop'` or `'next-test'`: where the assertion counters made outside a test go; Jest `'next-test'`, neutral and Vitest `'drop'`), and `CorePolicy.boundaryTurns` gains `skippedTest`, `suiteStart`, `suiteEnd`, `runStart`, `retry`, `retryEnd` (an attempt that ends inside jest-circus's retry loop) and `retryExit`, with Jest's recorded values (`runtime/microtask-turns-*`). `LifecycleListener` and `EnvironmentInstance.onTestEvent` may return any thenable, not only a `Promise`. `ImportFile` takes an optional second argument, `evaluated`, which a loader calls as the test file's own evaluation ends; `FileRegistry.import` takes it as a third.
- c5230cd: A matched test file that declares no tests fails, as it does in Jest 30.5.2 and Vitest 5.0.5. Under `provino jest`, a helper under `__tests__`, or a file of one empty `describe`, is a `FAIL` line with "Your test suite must contain at least one test.", counts as a failed suite, ends the run with exit code 1 (also under `--passWithNoTests`, which is about finding no files), and is `failed` with that message in `--json`, where Provino reported it as passed. A file whose tests are all skipped or todo, or that `-t` left no test of, declared some, so it is unchanged. Jest's rule is that a file which loaded and has no test result reads that way whatever errors it holds (an error circus files for a hook in a `describe` with no test, a timer that throws), where a file that threw while loading, or whose environment's teardown threw after it ran (Jest's `runTest` rejects then), keeps its own error, and a file that leaks (`--detectLeaks`) and has no test still reads that way, as Jest checks the results' length before the leaks. A file the worker's runner failed this way is `fail` whatever it declared, and the unhandled error it is charged with has the new origin `runner` (`UnhandledErrorOrigin`). The neutral policy and the Vitest dialect fail such a file too, unless `--passWithNoTests` is given, which is Vitest's rule; they passed it before. The `orchestrator` policy slice gains `noTestsFile: 'fail' | 'fail-unless-pass-with-no-tests' | 'pass'` (Jest `fail`; neutral `fail-unless-pass-with-no-tests`; the Vitest dialect the same, read from its source and not yet recorded), and `file-collect-end` gains `loadFailed`, set on a file that never loaded.
- 9a55f65: Each test file gets its own `process`, as Jest gives it: a copy of the worker's with listeners of its own and a copy of `env`, so an `exit`, `uncaughtException` or `SIGINT` listener a file (or its setup file) adds never reaches the next file in the worker and never runs at the worker's exit, a setup file that adds an `exit` listener per file no longer prints `MaxListenersExceededWarning`, and a file's `process.env` changes stay in the file. The `orchestrator` policy slice gains `processObject` (`'per-file' | 'shared'`: Jest and neutral `per-file`, Vitest `shared`), and `EnvironmentSetupContext` gains `processObject`, which `nodeEnvironment`, `jsdomEnvironment` and the Jest environment adapter read.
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
  - @provino/policy@0.1.0-rc.0
