# @provino/lazy

## 1.0.0-rc.1

### Patch Changes

- Updated dependencies [665f4e8]
  - @provino/types@1.0.0-rc.1

## 1.0.0-rc.0

### Minor Changes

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

- dd8b08f: A failed test's report lists the lazy values it evaluated (where each is defined and how long it took) and, for a definition that threw, the chain of reads that led to it (`chain: cart -> user`). `@provino/types` gains `LazyEvaluation` and `TaskResult.lazies`, filled on a failed `test-end` only. `@provino/lazy` marks a thrown definition value under `LAZY_CHAIN`, and its `evaluatedLazies` now returns `LazyEvaluation` in place of the `EvaluatedLazy` beta type, which is gone.
- cf22585: New package `@provino/lazy`: the public types of lazy variables (`Lazy`, `LazyApi`, `Values`, `ReservedKey`, the shared-example and shared-context types), `LazyError` with its codes, `LAZY_CHAIN`, and the `lazy`, `sharedExamples`, `itBehavesLike`, `includeExamples`, `sharedContext`, `includeContext` and `evaluatedLazies` entry points. They read the runtime the worker installs under `Symbol.for('provino.lazy.runtime')` and throw `LAZY_NO_RUNTIME` without one. The runtime arrives in later changes.

### Patch Changes

- 28c95d9: Fixtures in core: `test.extend` (object, `[value, options]` and builder forms) and `test.override`, with `test`, `file` and `worker` scopes, `auto` and `injected` entries and cleanups after `afterEach`, under the neutral policy and the Vitest dialect (Vitest 5.0.5's fixture errors, word for word); the Jest dialect's `test` has neither. `LazyHost.definitions` holds each suite's definition table, which lazy values now live in.
  
  `LazyHost` now requires `definitions(suite)`: a host you implement yourself (as `@provino/lazy`'s tests do) must add it, returning one `Map` per suite handle. The policy gains `core.definitions.plainSuiteHook` (`pass-suite` for the neutral policy and Jest, `refuse-fixtures` for Vitest).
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

- Updated dependencies [7a650ed]
- Updated dependencies [519a96a]
- Updated dependencies [feb5543]
- Updated dependencies [40d09d1]
  - @provino/types@0.1.0-rc.16

## 0.1.0-rc.15

### Patch Changes

- Updated dependencies [a0569b8]
- Updated dependencies [d43672a]
- Updated dependencies [beec654]
  - @provino/types@0.1.0-rc.15

## 0.1.0-rc.14

### Patch Changes

- @provino/types@0.1.0-rc.14

## 0.1.0-rc.13

### Patch Changes

- Updated dependencies [ad3db57]
  - @provino/types@0.1.0-rc.13

## 0.1.0-rc.12

### Patch Changes

- Updated dependencies [22f6272]
  - @provino/types@0.1.0-rc.12

## 0.1.0-rc.11

### Patch Changes

- Updated dependencies [514f338]
- Updated dependencies [bb82b45]
- Updated dependencies [8660a21]
- Updated dependencies [cfb5974]
  - @provino/types@0.1.0-rc.11

## 0.1.0-rc.10

### Patch Changes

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

- 28c95d9: Fixtures in core: `test.extend` (object, `[value, options]` and builder forms) and `test.override`, with `test`, `file` and `worker` scopes, `auto` and `injected` entries and cleanups after `afterEach`, under the neutral policy and the Vitest dialect (Vitest 5.0.5's fixture errors, word for word); the Jest dialect's `test` has neither. `LazyHost.definitions` holds each suite's definition table, which lazy values now live in.
  
  `LazyHost` now requires `definitions(suite)`: a host you implement yourself (as `@provino/lazy`'s tests do) must add it, returning one `Map` per suite handle. The policy gains `core.definitions.plainSuiteHook` (`pass-suite` for the neutral policy and Jest, `refuse-fixtures` for Vitest).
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

- dd8b08f: A failed test's report lists the lazy values it evaluated (where each is defined and how long it took) and, for a definition that threw, the chain of reads that led to it (`chain: cart -> user`). `@provino/types` gains `LazyEvaluation` and `TaskResult.lazies`, filled on a failed `test-end` only. `@provino/lazy` marks a thrown definition value under `LAZY_CHAIN`, and its `evaluatedLazies` now returns `LazyEvaluation` in place of the `EvaluatedLazy` beta type, which is gone.
- cf22585: New package `@provino/lazy`: the public types of lazy variables (`Lazy`, `LazyApi`, `Values`, `ReservedKey`, the shared-example and shared-context types), `LazyError` with its codes, `LAZY_CHAIN`, and the `lazy`, `sharedExamples`, `itBehavesLike`, `includeExamples`, `sharedContext`, `includeContext` and `evaluatedLazies` entry points. They read the runtime the worker installs under `Symbol.for('provino.lazy.runtime')` and throw `LAZY_NO_RUNTIME` without one. The runtime arrives in later changes.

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
