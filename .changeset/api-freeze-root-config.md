---
"provino": minor
"@provino/dialect-jest": minor
"@provino/config": minor
"@provino/types": minor
"@provino/lazy": minor
"@provino/env-node": minor
---

Freeze `provino`'s root, config and environment types and the Jest dialect's root entry ahead of 1.0. Breaking for 0.x users:

- `ProvinoWorkerApiError` is removed: every `provino` export now throws `ProvinoApiError` (exported from `provino` with `ProvinoApiErrorCode`), whose codes include `PROVINO_NO_WORKER_API` and `PROVINO_NATIVE_ONLY`. Catch `ProvinoApiError` and read `code` as before.
- `ProvinoApiError` takes `(code, message, options?)`, as every Provino error does; `NodeEnvironmentError` gains the `options` argument (`{ cause }`). Construct them with the code first.
- `WorkerApi` is removed. Type the globals with `SuiteApi`, `TestApi`, `FixtureTestApi`, `ProvinoExpect` and `ProvinoApi['beforeAll']` (all exported from `provino`); `provino/globals` now uses them.
- `LazyErrorCode` is a literal union of its 14 codes (the same values); nothing to change.
- `provino/config`: `plugins`, `alsoServe`, `PluginRegistry` and `PluginKeys` are removed (a config that sets `plugins` or `alsoServe` still fails with `CONFIG_UNSUPPORTED`). Drop the keys.
- `provino/config`: `IsolationTier` no longer has `'realm'`, and `isolation: 'realm'` now fails as the config loads with `CONFIG_UNSUPPORTED` instead of in each worker. Use `'none'`, `'registry'` or `'process'`.
- `provino/config`: `environment` is `BuiltinEnvironmentName` (`'node' | 'jsdom' | 'happy-dom'`), the only names a config resolves. Use one of the three.
- `provino/config`: the project keys (`name`, `root`, `dialect`) and the run keys (`projects`, `pool`, `maxWorkers`, `execArgv`, `coverage`) are declared on `ProjectConfig` and `ProvinoConfigInput` themselves; nothing to change.
- A config function now gets `command: 'watch'` under `provino run --watch` (it was always `'run'`). Branch on it if your config should differ in watch mode.
- `provino/environment`: `nodeEnvironment`, `jsdomEnvironment` and `happyDomEnvironment` are typed `BuiltinEnvironment<Name>` (their `name` only), with `BuiltinEnvironment` and `BuiltinEnvironmentName` exported. Name an environment by its string in a config.
- `@provino/dialect-jest`'s root entry holds only `JestDialectOptions` and the registration that makes `dialect: 'jest'` type-check. `jestDialect`, `jestPolicy`, `jestExpectPolicy`, `jestHoistPolicy` and `jestMockPolicy` moved to `@provino/dialect-jest/internal/dialect`, which carries no semver promise. Name the dialect with `dialect: 'jest'` in a config instead of importing its value.
