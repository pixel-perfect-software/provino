---
"provino": minor
"@provino/dialect-jest": minor
"@provino/config": minor
"@provino/types": minor
"@provino/lazy": minor
"@provino/env-node": minor
"@provino/env-jsdom": minor
---

Freeze `provino`'s root, config and environment entries and the Jest dialect's root entry ahead of 1.0. Breaking for 0.x users:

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
