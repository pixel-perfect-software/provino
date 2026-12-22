# @provino/config

## 1.0.0-rc.1

### Patch Changes

- Updated dependencies [15e2bf5]
- Updated dependencies [665f4e8]
  - @provino/resolver@1.0.0-rc.1
  - @provino/transform@1.0.0-rc.1
  - @provino/types@1.0.0-rc.1
  - @provino/policy@1.0.0-rc.1

## 1.0.0-rc.0

### Minor Changes

- c3a230c: Narrow the API that semver promises ahead of 1.0. Breaking for 0.x users:
  
  - `provino/jest` and `provino/vitest` are removed. A config names the Jest dialect with `dialect: 'jest'` and never needs the dialect value; for the name to type-check, bring the add-on's declarations into the program with `import type {} from '@provino/dialect-jest'`.
  - The `dialects` config key is removed, and a config that sets it now fails with `CONFIG_UNKNOWN_KEY`. Use `dialect: 'jest'` instead.
  - `provino/environment`: `defineEnvironment` and the authoring types (`Environment`, `EnvironmentInstance`, `EnvironmentSetupContext`, `EnvironmentRealm`, `EnvironmentScope`, `EnvironmentTeardownReport`, `Pragmas`, `ProcessObject`, `WindowIntrinsics`) are no longer exported: a config can't name a custom environment yet.
  - `@provino/dialect-jest`'s `/node`, `/results`, `/runtime`, `/affected`, `/global-setup` and `/inline-snapshots` subpaths move to `/internal/*`. They are what `provino` loads from the add-on, with no API promise; import from the package root only.
  - `@provino/types`, `@provino/env-node`, `@provino/env-jsdom`, `@provino/env-happy-dom` and `@provino/dialect-vitest` no longer promise a stable API (`@provino/dialect-vitest` is experimental until the Vitest dialect lands). Import the types a config or reporter needs from `provino/config` (now also `ConfigCoverage`, `ConfigResolve`, `ConfigTimeouts`, `CoverageReporterName`, `IsolationTier`, `MetricThresholds`, `PoolKind`), `provino/environment` and `provino/reporters` (now also `ReporterEvents`, `ReporterHandlers`, `RunInfo`, `RunSummary`, `RunEndReason`, `FileInfo`, `FileResult`, `FileTask`, `SuiteTask`, `TestTask`, `RuntimeEventOf`, `CoverageSummary`, `SerializedError` and the types they reach). `FileInfo`, `RunInfo`, `CoverageSummary` and `CoverageTotals` are now `@public` (their members `FileInfo.expectedMs` and `RunInfo.workers` stay `@beta`).
  - `dialect: 'vitest'` is not available from a config until the Vitest dialect lands after 1.0: `provino vitest` refuses meanwhile, and `@provino/dialect-vitest` is experimental.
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
- 3711e5d: A `provino.config.ts` (or `.mts`, `.cts`) that Node's type stripping can't take, such as one with an `enum`, a namespace with values or a parameter property, now loads through Provino's own Oxc transform, as do the local `.ts` files it imports. On Node 22.15 to 22.17, which don't strip types, every TypeScript config takes that path. A config Node strips loads as before, and `load.ts` itself loads Oxc only for the fallback. A config's top-level code never runs twice: when Node refuses a helper that the running config requires or imports dynamically, the load fails with a message that says so, instead of retrying.

### Patch Changes

- 088dffb: A Jest environment class (`jest-environment-jsdom`, `jest-fixed-jsdom`, a project's own) now runs a test file only in a vm context of its own, as Jest runs it, which is how `provino jest` runs every file. A `provino.config` with `dialect: 'jest'` that sets `isolation` to `none` or `registry` can no longer put one on the worker's global: a file with any `@jest-environment` docblock (`node` included, which resolves to `jest-environment-node`'s class) fails with `ORCH_BAD_ENVIRONMENT`, naming the file, the environment and the tier, and a project that names one at those tiers is refused when its config loads (`CONFIG_UNSUPPORTED`). A `runner: 'jest-light-runner'` project now ignores a `@jest-environment` docblock, as that runner does, so the file runs in the worker's Node global. `provino jest` on Jest's own runner, and native and Vitest projects, run as before.
  
  `@provino/env-shared` drops the `populateGlobal` options and the helpers only the removed Jest adapter path used (`selfReferences`, `selfReferenceAccessors`, `nodeInternalKeys`, `ownKeysOnly`, `replaceableAccessors`, `keepStatics`, `callerFileName`, `linkWindowImpl`, `linkWindowIdentity`).
- c38ab86: `provino jest` follows a project's `haste.defaultPlatform` and `haste.platforms` as Jest does: a specifier without an extension tries every module file extension with the default platform (`Button.ios.ts`), then with `native` when `platforms` lists it, then the plain file. A React Native preset's shim that re-exports its platform file (`Platform.js` requiring `./Platform`) now reaches `Platform.ios.js` instead of itself, and a package under `node_modules` that the transform takes follows the same order. A project without platforms resolves as before.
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
- Updated dependencies [fc01ea3]
- Updated dependencies [fab9643]
- Updated dependencies [845fc0f]
  - @provino/types@1.0.0-rc.0
  - @provino/policy@1.0.0-rc.0
  - @provino/transform@1.0.0-rc.0
  - @provino/resolver@1.0.0-rc.0

## 0.1.0

### Patch Changes

- 514f338: A native config takes a `define` key: compile-time replacements in the project's own modules, as a bundler's `define` makes them, so a module that reads `import.meta.env.DEV` or `process.env.NODE_ENV` runs without the runner emulating a bundler.
- 8660a21: A native project's jsdom has `matchMedia`, `scrollIntoView`, `animate`, `ResizeObserver` and a client rect for a displayed element, so a setup file no longer writes them. Turn them off with `environmentOptions: { standIns: false }`.
- cfb5974: A native project can import an asset or a style file. `import logo from './logo.svg'` is the file's URL as a Vite dev server writes it (`/src/logo.svg`, or `/@fs/<path>` outside the project root), a `.css` or `.scss` import is an empty module, and a `*.module.css` import is an object that answers each name with itself. `?raw` imports the file's text and `?url` its URL. A `mock()` of the file still wins, so does a transform the project configures for it, and a dependency's own asset or stylesheet import works too. Projects on the Jest or Vitest dialect are unchanged.
- b2ab699: Projects of a `provino.config.*` may share a root when their `include` globs select different files, so some files of one `src/` can run in node and others in jsdom. A run is refused (exit 2) only when a file would run in more than one project, and the message names the projects and the files. In a watch session a new file that makes an overlap fails that run, not the session.
  
  Behaviour change: projects whose roots nest (for example `.` and `packages/a`) and that both select one file used to run it twice without a word; the run is now refused, so give their `include` globs no file in common.
- a0569b8: `provino vitest` runs a project's Vite plugins. A config with `plugins` is read through the project's own `vitest/node` (every plugin's `config` and `configResolved` hook runs), and each worker reads the config again and runs the plugins' `buildStart`, `resolveId`, `load` and `transform` hooks on the modules an `import` reaches, in Vite 8's order (`enforce`, then each hook's `order`) and with Vite's `filter` rules (an `id` glob is joined onto the root, a `code` string matches code that contains it). A virtual or `\0` module a plugin resolves and loads works, `vi.mock` of a virtual module or of a plugin's alias applies, `this.resolve` skips the calling plugin, and a normal plugin sees a TypeScript module (a `.vue` block with `lang.ts` too) after its types are taken out, as after Vite's own step. `@vitejs/plugin-vue`, `@sveltejs/vite-plugin-svelte`, `vite-tsconfig-paths` and `vite-plugin-svgr` work. A `define` key with a JSON value is a global of the worker, as Vitest sets it. `@vitejs/plugin-react` is left out (Oxc compiles JSX); a hook that needs the module graph fails with `VITE_HOOK_UNSUPPORTED`, naming the plugin, and the dev server's hooks are never called. A `require` of a module a plugin owns or transforms fails with `LOADER_MODULE_HOST_FAILED`, as does a hook that throws, naming the hook, the module and its importer. Without Vite installed the plugins and `define` are not applied, with one warning. A project without plugins loads none of this and pays nothing for it.
- 7daea04: The contracts for Provino-native projects (B27, D184 to D186). `ProvinoConfigInput` gains `timeouts`, `resolve` (`conditions`, `aliases`, `tsconfig`), `environmentOptions`, and the run keys `pool` and `maxWorkers`; `setupFiles` may name a package. `ProvinoConfig` is what `defineConfig` will take. These are types only for now: until a later release reads them, a config that sets one is refused with `CONFIG_UNSUPPORTED`. `NativeRuntimeRefs` and `ResolveProjectOptions.native` carry the native runtime's matcher table, served modules and globals for a project with no dialect.
- ce31acb: Error and help messages no longer name internal task ids. A non-empty `plugins` or `alsoServe` says `config key "plugins" isn't supported yet`; `provino --help` no longer says that a build loads the Jest dialect's code or points at the task that builds a refused flag; and the "not implemented yet", "not supported yet" and "not applied" texts of `provino run`, `provino jest` and `provino vitest`, the loader, the environments, core, the orchestrator, coverage, the transform and the inline snapshot matchers drop their task and decision references.
- ba5e5f7: Native module mocks: a project with no dialect can `import { mock, unmock, importActual } from 'provino'`. A top-level `mock(specifier, factory?)` is hoisted above the file's imports; the factory returns the module's exports as an object (or a Promise of them) and is given `importOriginal`; no factory is an automock. `HoistPolicy` gains the optional `importedCalls` (named imports that are hoisted calls themselves) and `NativeRuntimeRefs` the optional `hoist`; both are additions no existing value has to change for. `@provino/policy` exports `nativeHoistPolicy(module)` and `NATIVE_HOISTED_CALLS`.
- 4534450: A native `provino.config.*` takes a top-level `execArgv`: the Node flags each forked or threaded worker starts with (`['--conditions=development']`), added after the coordinator's own. It is top level only (a project in `projects` refuses it), and an `inline` pool or an in-band run ignores it.
- e1ac91d: `provino jest --projects a b` (or a config's `projects`) no longer fails with Node's `ERR_INTERNAL_ASSERTION` when the projects share a CommonJS custom `resolver`, such as `ts-jest-resolver`. The Jest dialect loads what a Jest config names as jest-util's `requireOrImportModule` does: a plain `require` (an `import()` for `.mjs`/`.mts`, or when `require` refuses an ES module), so a config, reporter, watch plugin or results processor loads once per process, and a custom resolver is loaded once per process by its real path and shared by every project, as jest-resolve's `preloadedResolvers` is. A preset is still read afresh for each project, as Jest deletes it from `require.cache` first. Before, each project imported the resolver afresh at the same time, and a second fresh load of a CommonJS file removed its entry from Node's module cache while Node was still loading the first.
  
  A resolver that throws as it loads is `JEST_CONFIG_RESOLVER_LOAD_FAILED`, with a message that names the resolver and the first line of what it threw, and what it threw as the `cause`, and `provino jest` prints that error's stack, as jest-cli does. `@provino/config` no longer exports `importConfigModule` (only `loadConfigFile` called it, and its `withoutDefault` option, which served Jest's resolver, is gone): the `provino.config.*` loader runs fresh loads of one file (by its real path) one after another, so two runs that overlap on one config can't meet the same assertion.
- d43672a: `provino vitest` supports `inject`: the values of the config's `test.provide` and of a global setup's `project.provide` (a global setup's value wins for a key both give) reach the tests, and an `injected: true` fixture reads its provided value over its default. Under `test.projects` every project gets the root's `test.provide` and what the root's global setup provided under its own values, whether or not it extends the root, and the root's global setup runs once, for the root. A global setup two projects list runs once for each, with that project. Each test file reads its own copy of the provided values (files share one under `isolate: false`). A value that can't be cloned is refused with Vitest's text, before any global setup runs.
- Updated dependencies [43cab28]
- Updated dependencies [921fde7]
- Updated dependencies [514f338]
- Updated dependencies [bb82b45]
- Updated dependencies [8660a21]
- Updated dependencies [cfb5974]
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
- Updated dependencies [4feaef4]
- Updated dependencies [a9571da]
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
- Updated dependencies [5713e8e]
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
- Updated dependencies [30b872f]
- Updated dependencies [ecc8972]
- Updated dependencies [55de21e]
- Updated dependencies [c2970a6]
- Updated dependencies [beec654]
- Updated dependencies [4f255d8]
- Updated dependencies [40d09d1]
- Updated dependencies [a21fdff]
- Updated dependencies [8bdbeff]
  - @provino/policy@0.1.0
  - @provino/transform@0.1.0
  - @provino/types@0.1.0
  - @provino/resolver@0.1.0

## 0.1.0-rc.17

### Patch Changes

- @provino/policy@0.1.0-rc.17
  - @provino/resolver@0.1.0-rc.17
  - @provino/transform@0.1.0-rc.17
  - @provino/types@0.1.0-rc.17

## 0.1.0-rc.16

### Patch Changes

- Updated dependencies [7a650ed]
- Updated dependencies [519a96a]
- Updated dependencies [feb5543]
- Updated dependencies [40d09d1]
- Updated dependencies [8bdbeff]
  - @provino/types@0.1.0-rc.16
  - @provino/policy@0.1.0-rc.16
  - @provino/transform@0.1.0-rc.16
  - @provino/resolver@0.1.0-rc.16

## 0.1.0-rc.15

### Patch Changes

- a0569b8: `provino vitest` runs a project's Vite plugins. A config with `plugins` is read through the project's own `vitest/node` (every plugin's `config` and `configResolved` hook runs), and each worker reads the config again and runs the plugins' `buildStart`, `resolveId`, `load` and `transform` hooks on the modules an `import` reaches, in Vite 8's order (`enforce`, then each hook's `order`) and with Vite's `filter` rules (an `id` glob is joined onto the root, a `code` string matches code that contains it). A virtual or `\0` module a plugin resolves and loads works, `vi.mock` of a virtual module or of a plugin's alias applies, `this.resolve` skips the calling plugin, and a normal plugin sees a TypeScript module (a `.vue` block with `lang.ts` too) after its types are taken out, as after Vite's own step. `@vitejs/plugin-vue`, `@sveltejs/vite-plugin-svelte`, `vite-tsconfig-paths` and `vite-plugin-svgr` work. A `define` key with a JSON value is a global of the worker, as Vitest sets it. `@vitejs/plugin-react` is left out (Oxc compiles JSX); a hook that needs the module graph fails with `VITE_HOOK_UNSUPPORTED`, naming the plugin, and the dev server's hooks are never called. A `require` of a module a plugin owns or transforms fails with `LOADER_MODULE_HOST_FAILED`, as does a hook that throws, naming the hook, the module and its importer. Without Vite installed the plugins and `define` are not applied, with one warning. A project without plugins loads none of this and pays nothing for it.
- d43672a: `provino vitest` supports `inject`: the values of the config's `test.provide` and of a global setup's `project.provide` (a global setup's value wins for a key both give) reach the tests, and an `injected: true` fixture reads its provided value over its default. Under `test.projects` every project gets the root's `test.provide` and what the root's global setup provided under its own values, whether or not it extends the root, and the root's global setup runs once, for the root. A global setup two projects list runs once for each, with that project. Each test file reads its own copy of the provided values (files share one under `isolate: false`). A value that can't be cloned is refused with Vitest's text, before any global setup runs.
- Updated dependencies [a0569b8]
- Updated dependencies [d43672a]
- Updated dependencies [beec654]
  - @provino/transform@0.1.0-rc.15
  - @provino/types@0.1.0-rc.15
  - @provino/policy@0.1.0-rc.15
  - @provino/resolver@0.1.0-rc.15

## 0.1.0-rc.14

### Patch Changes

- Updated dependencies [f8d64af]
  - @provino/policy@0.1.0-rc.14
  - @provino/resolver@0.1.0-rc.14
  - @provino/transform@0.1.0-rc.14
  - @provino/types@0.1.0-rc.14

## 0.1.0-rc.13

### Patch Changes

- Updated dependencies [ad3db57]
  - @provino/types@0.1.0-rc.13
  - @provino/policy@0.1.0-rc.13
  - @provino/resolver@0.1.0-rc.13
  - @provino/transform@0.1.0-rc.13

## 0.1.0-rc.12

### Patch Changes

- Updated dependencies [22f6272]
  - @provino/types@0.1.0-rc.12
  - @provino/policy@0.1.0-rc.12
  - @provino/resolver@0.1.0-rc.12
  - @provino/transform@0.1.0-rc.12

## 0.1.0-rc.11

### Patch Changes

- 514f338: A native config takes a `define` key: compile-time replacements in the project's own modules, as a bundler's `define` makes them, so a module that reads `import.meta.env.DEV` or `process.env.NODE_ENV` runs without the runner emulating a bundler.
- 8660a21: A native project's jsdom has `matchMedia`, `scrollIntoView`, `animate`, `ResizeObserver` and a client rect for a displayed element, so a setup file no longer writes them. Turn them off with `environmentOptions: { standIns: false }`.
- cfb5974: A native project can import an asset or a style file. `import logo from './logo.svg'` is the file's URL as a Vite dev server writes it (`/src/logo.svg`, or `/@fs/<path>` outside the project root), a `.css` or `.scss` import is an empty module, and a `*.module.css` import is an object that answers each name with itself. `?raw` imports the file's text and `?url` its URL. A `mock()` of the file still wins, so does a transform the project configures for it, and a dependency's own asset or stylesheet import works too. Projects on the Jest or Vitest dialect are unchanged.
- b2ab699: Projects of a `provino.config.*` may share a root when their `include` globs select different files, so some files of one `src/` can run in node and others in jsdom. A run is refused (exit 2) only when a file would run in more than one project, and the message names the projects and the files. In a watch session a new file that makes an overlap fails that run, not the session.
  
  Behaviour change: projects whose roots nest (for example `.` and `packages/a`) and that both select one file used to run it twice without a word; the run is now refused, so give their `include` globs no file in common.
- Updated dependencies [514f338]
- Updated dependencies [bb82b45]
- Updated dependencies [8660a21]
- Updated dependencies [cfb5974]
  - @provino/types@0.1.0-rc.11
  - @provino/policy@0.1.0-rc.11
  - @provino/transform@0.1.0-rc.11
  - @provino/resolver@0.1.0-rc.11

## 0.1.0-rc.10

### Patch Changes

- Updated dependencies [43cab28]
- Updated dependencies [921fde7]
  - @provino/policy@0.1.0-rc.10
  - @provino/transform@0.1.0-rc.10
  - @provino/types@0.1.0-rc.10
  - @provino/resolver@0.1.0-rc.10

## 0.1.0-rc.9

### Patch Changes

- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
  - @provino/types@0.1.0-rc.9
  - @provino/policy@0.1.0-rc.9
  - @provino/resolver@0.1.0-rc.9
  - @provino/transform@0.1.0-rc.9

## 0.1.0-rc.8

### Patch Changes

- 4534450: A native `provino.config.*` takes a top-level `execArgv`: the Node flags each forked or threaded worker starts with (`['--conditions=development']`), added after the coordinator's own. It is top level only (a project in `projects` refuses it), and an `inline` pool or an in-band run ignores it.
- Updated dependencies [4534450]
  - @provino/types@0.1.0-rc.8
  - @provino/policy@0.1.0-rc.8
  - @provino/resolver@0.1.0-rc.8
  - @provino/transform@0.1.0-rc.8

## 0.1.0-rc.7

### Patch Changes

- 7daea04: The contracts for Provino-native projects (B27, D184 to D186). `ProvinoConfigInput` gains `timeouts`, `resolve` (`conditions`, `aliases`, `tsconfig`), `environmentOptions`, and the run keys `pool` and `maxWorkers`; `setupFiles` may name a package. `ProvinoConfig` is what `defineConfig` will take. These are types only for now: until a later release reads them, a config that sets one is refused with `CONFIG_UNSUPPORTED`. `NativeRuntimeRefs` and `ResolveProjectOptions.native` carry the native runtime's matcher table, served modules and globals for a project with no dialect.
- ce31acb: Error and help messages no longer name internal task ids. A non-empty `plugins` or `alsoServe` says `config key "plugins" isn't supported yet`; `provino --help` no longer says that a build loads the Jest dialect's code or points at the task that builds a refused flag; and the "not implemented yet", "not supported yet" and "not applied" texts of `provino run`, `provino jest` and `provino vitest`, the loader, the environments, core, the orchestrator, coverage, the transform and the inline snapshot matchers drop their task and decision references.
- ba5e5f7: Native module mocks: a project with no dialect can `import { mock, unmock, importActual } from 'provino'`. A top-level `mock(specifier, factory?)` is hoisted above the file's imports; the factory returns the module's exports as an object (or a Promise of them) and is given `importOriginal`; no factory is an automock. `HoistPolicy` gains the optional `importedCalls` (named imports that are hoisted calls themselves) and `NativeRuntimeRefs` the optional `hoist`; both are additions no existing value has to change for. `@provino/policy` exports `nativeHoistPolicy(module)` and `NATIVE_HOISTED_CALLS`.
- Updated dependencies [28c95d9]
- Updated dependencies [5a4dce2]
- Updated dependencies [9f7b73d]
- Updated dependencies [7daea04]
- Updated dependencies [c730222]
- Updated dependencies [021f020]
- Updated dependencies [6002b7a]
- Updated dependencies [26b1b86]
- Updated dependencies [ce31acb]
- Updated dependencies [ba5e5f7]
- Updated dependencies [5713e8e]
- Updated dependencies [30b872f]
- Updated dependencies [ecc8972]
- Updated dependencies [55de21e]
- Updated dependencies [c2970a6]
  - @provino/types@0.1.0-rc.7
  - @provino/policy@0.1.0-rc.7
  - @provino/transform@0.1.0-rc.7
  - @provino/resolver@0.1.0-rc.7

## 0.1.0-rc.6

### Patch Changes

- @provino/policy@0.1.0-rc.6
  - @provino/transform@0.1.0-rc.6
  - @provino/types@0.1.0-rc.6

## 0.1.0-rc.5

### Patch Changes

- @provino/policy@0.1.0-rc.5
  - @provino/transform@0.1.0-rc.5
  - @provino/types@0.1.0-rc.5

## 0.1.0-rc.4

### Patch Changes

- @provino/policy@0.1.0-rc.4
  - @provino/transform@0.1.0-rc.4
  - @provino/types@0.1.0-rc.4

## 0.1.0-rc.3

### Patch Changes

- @provino/policy@0.1.0-rc.3
  - @provino/transform@0.1.0-rc.3
  - @provino/types@0.1.0-rc.3

## 0.1.0-rc.2

### Patch Changes

- Updated dependencies [d015c8e]
  - @provino/types@0.1.0-rc.2
  - @provino/policy@0.1.0-rc.2
  - @provino/transform@0.1.0-rc.2

## 0.1.0-rc.1

### Patch Changes

- @provino/policy@0.1.0-rc.1
  - @provino/transform@0.1.0-rc.1
  - @provino/types@0.1.0-rc.1

## 0.1.0-rc.0

### Patch Changes

- e1ac91d: `provino jest --projects a b` (or a config's `projects`) no longer fails with Node's `ERR_INTERNAL_ASSERTION` when the projects share a CommonJS custom `resolver`, such as `ts-jest-resolver`. The Jest dialect loads what a Jest config names as jest-util's `requireOrImportModule` does: a plain `require` (an `import()` for `.mjs`/`.mts`, or when `require` refuses an ES module), so a config, reporter, watch plugin or results processor loads once per process, and a custom resolver is loaded once per process by its real path and shared by every project, as jest-resolve's `preloadedResolvers` is. A preset is still read afresh for each project, as Jest deletes it from `require.cache` first. Before, each project imported the resolver afresh at the same time, and a second fresh load of a CommonJS file removed its entry from Node's module cache while Node was still loading the first.
  
  A resolver that throws as it loads is `JEST_CONFIG_RESOLVER_LOAD_FAILED`, with a message that names the resolver and the first line of what it threw, and what it threw as the `cause`, and `provino jest` prints that error's stack, as jest-cli does. `@provino/config` no longer exports `importConfigModule` (only `loadConfigFile` called it, and its `withoutDefault` option, which served Jest's resolver, is gone): the `provino.config.*` loader runs fresh loads of one file (by its real path) one after another, so two runs that overlap on one config can't meet the same assertion.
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
  - @provino/transform@0.1.0-rc.0
  - @provino/policy@0.1.0-rc.0
