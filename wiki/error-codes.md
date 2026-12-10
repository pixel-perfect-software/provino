# Error codes and exit codes

Provino's errors carry a stable `code`. This page lists the ones you can meet from `provino`, its config and the `@provino/dialect-jest` add-on, what each means, and what to do.

**Where a code shows.** Two kinds of error can be caught in your own code, and each has a `code` property: `ProvinoApiError` and `LazyError`, both exported by `provino`. Every other code on this page reaches you as text. A usage or config error prints as `Provino: <message>`, with the cause chain under it as `caused by: …`, and the run exits with the code in the table below, so find it by its message and its exit code. An error in a test file shows in that file's failure. A code reaches a custom reporter as `SerializedError.code`; the `normalized-json` report drops it, so look the message up here.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Every test passed. |
| 1 | A test failed, a file failed to load or crashed, or no test file was found (`--passWithNoTests` makes that last one pass). Also a run whose coverage missed a threshold, an unhandled error under the default policy, a reporter that threw, an add-on that cannot be used (`PROVINO_DIALECT_*` below) and a bug (the stack is printed). |
| 2 | A usage or config error: a bad flag or value, a `CONFIG_*` error, or a run option that makes no sense. Both are listed under [Usage and run options](#usage-and-run-options). |
| 129 | `SIGHUP` ended the run. |
| 130 | `SIGINT` (Ctrl+C) ended the run. A second Ctrl+C kills every worker at once. |
| 143 | `SIGTERM` ended the run. |

`provino jest` keeps Jest's own exit codes: a usage or config error is **1** there, not 2. `provino vitest` uses 1 for every error.

## Usage and run options

These are raised before any test runs. They print as `Provino: <message>` and exit 2 under `provino run` and `run()`. They are not errors you can catch by class: match the message.

| Code | Meaning and what to do |
| --- | --- |
| `PROVINO_USAGE` | An option or argument is missing, unknown or has a bad value: `Provino: Unknown option '--…'`, `--outputFile` without a document reporter, two reporters that both write to stdout, an unknown reporter name, a `maxWorkers` that is not a whole number of at least 1. The message is followed by the usage text. Fix the command line; `provino --help` lists every option. |
| `ORCH_BAD_PATTERN` | The `-t` or a file pattern is not a valid regular expression. |
| `ORCH_BAD_OPTION` | A run option has a value that makes no sense (a `maxFilesPerWorker` of 0, a negative timeout, `--update-timings` with `--shard`). The message names the option and the value. |
| `ORCH_OVERLAPPING_PROJECTS` | Two projects discovered the same test file. Make their `include` globs disjoint. |
| `ORCH_BAD_TIMINGS` | The timings file cannot be read, is not JSON or is not a version 1 timings file. Fix or delete it. |

### `CONFIG_*`

Raised while a `provino.config.*` (or a project's config) is loaded and checked. The message names the key. They print as `Provino: <message>` and exit 2 under `provino run`.

| Code | Meaning and what to do |
| --- | --- |
| `CONFIG_LOAD_FAILED` | The config file could not be imported, its function threw, or a dialect's detection or a policy behaviour could not run. The `caused by:` lines show the underlying error. Fix that error. |
| `CONFIG_INVALID` | The file's export, or one key in it, has the wrong shape or value. Examples: a `root` that is not a directory, two projects with one name, a `projects` glob that matches nothing, an `include` that is not an array of strings, a `setupFiles` entry that does not resolve (the message names `setupFiles[0]`), a bad `define` key, an unknown coverage reporter name. |
| `CONFIG_UNKNOWN_KEY` | A key no project reads. The message names the nearest known key when one is close. A key that belongs to the whole run (`projects`, `pool`, `maxWorkers`, `execArgv`, `coverage`) inside a project says so. A dialect's options key (`jest`) is unknown until its add-on is installed. |
| `CONFIG_UNSUPPORTED` | A key that is not built: a non-empty `plugins` or `alsoServe`, or the `realm` isolation tier (named, or a policy's default) with an environment that runs in the worker's realm only, Provino's own `jsdom` and `happy-dom` (the message names the environment); or the other way round, `none` or `registry` with an environment that runs a file only in a vm context of its own, a Jest environment class (the message names the environment and the tier). Remove the key, or set `isolation` to the tier the environment runs at. |
| `CONFIG_UNKNOWN_DIALECT` | `dialect` names a dialect Provino does not have. For `'jest'`, install `@provino/dialect-jest` at the same version as `provino`. |
| `CONFIG_DIALECT_TIE` | Several dialects matched the project equally well. Name one with `dialect`. |
| `CONFIG_UNKNOWN_ENVIRONMENT` | `environment` is not `node`, `jsdom` or `happy-dom`. |
| `CONFIG_BAD_DIALECT_OPTIONS` | The options you gave a dialect (the `jest` key) failed its schema, or its policy factory threw. The message lists each issue as `path: message`. |

## `ProvinoApiError`

Thrown by the test API that `provino` exports (`describe`, `expect`, `fn`, …). `import { ProvinoApiError } from 'provino'`, and check `error.code`.

| Code | Meaning and what to do |
| --- | --- |
| `PROVINO_NO_WORKER_API` | A `provino` export was used where Provino has installed no test API: outside a test file Provino is running (a plain Node script), or in a Jest-dialect project with `injectGlobals` off. Run the file through `provino`. |
| `PROVINO_NATIVE_ONLY` | A name only a [native project](native.md) has was used in a Jest-dialect project. For `fn`, `spyOn`, `replaceProperty`, `stubGlobal`, `stubEnv`, `unstubAllGlobals`, `unstubAllEnvs`, `isMockFunction`, `mocks`, `timers`, `mock`, `unmock`, `importActual`, `requireActual`, `mocked`, `resetModules`, `isolateModules` and `isolateModulesAsync` the message names the `jest.*` member to use instead (`jest.fn`, `jest.mock`, `jest.requireActual`, `jest.mocked`, …). For `suite`, `aroundEach`, `aroundAll`, `onTestFinished` and `onTestFailed` it says the dialect's globals have no such name. |
| `API_MOCK_SPECIFIER` | `mock`, `unmock` or `importActual` was given a specifier that is not a string. |
| `API_MOCK_FACTORY` | `mock`'s factory is not a function. |
| `API_MOCK_FACTORY_UNINITIALIZED` | A mock factory read a binding before it was initialized (an import declared after the mock, or a top-level `const` the file has not reached). The message names the binding. A factory runs while the file's imports load. Import the value inside the factory (`await import(…)`), or use the `importOriginal` the factory is given. |
| `API_MOCK_SHARED_MODULE` | Under `isolation: 'none'`, `mock` or `unmock` was called from a module other than the test file. That module loads once per worker, so the mock would reach only the first file. Call `mock()` in each test file, or use `isolation: 'registry'`. |
| `API_MOCK_ISOLATION_NONE` | A test file ran under `isolation: 'none'` and called `mock` or `unmock` in a way Provino could not see before the file ran (Provino runs a file at `registry` when it can see the call). Call `mock` by name, as imported from `provino`; or give the file a `@provino-isolate registry` docblock; or use `isolation: 'registry'`. |
| `API_ISOLATE_CALLBACK` | `isolateModules` or `isolateModulesAsync` was given something other than a function. |

A `mock` call that is not at the top level of the file fails with `HOIST_NOT_TOP_LEVEL`, below.

## `LazyError`

Thrown by [lazy variables](lazy-variables.md). `import { LazyError } from 'provino'`; `instanceof` holds across copies of the package. Most carry the `file:line:column` of the definition they are about.

| Code | Meaning and what to do |
| --- | --- |
| `LAZY_RESERVED` | The key is reserved: `let`, `eager`, `override`, `from`, and the names JavaScript or test tools probe on any object (`then`, `toJSON`, `toString`, `valueOf`, `constructor`, `prototype`, `asymmetricMatch`, `$$typeof` and a few more). Pick another name. |
| `LAZY_DUPLICATE` | A key is defined twice in one suite, `override` included. Override it in a nested `describe` instead. |
| `LAZY_INVALID` | A definition is malformed: an empty or non-string key, no function to define it, an unknown scope, a `file` or `worker` scope inside a `describe` (it is only allowed at the top level of a test file), a timeout that is not above 0, a shared-example call that is not given a group, or an `override` with no definition in a suite around it. |
| `LAZY_NOT_COLLECTING` | `lazy.let`, `lazy.eager`, `override` or `includeExamples` ran inside a test or a hook. Define lazies while a `describe` body, or the top of the file, is being collected. |
| `LAZY_NO_TEST` | A lazy value was read where no test is running. Read it in a test or a `beforeAll`/`afterAll` hook, or use `$.from(ctx)` with a test's context. |
| `LAZY_UNDEFINED` | A key was read that no `lazy.let` defines for this test, or `parent()` was called in a definition with no outer one. |
| `LAZY_SCOPE` | A definition read one with a narrower scope (a `file` value reading a `test` one), or a `test`-scoped value was read in a suite hook where the policy does not allow it. Widen the scope of the value read, or read it in a test or `beforeEach`. |
| `LAZY_CYCLE` | Definitions read each other in a loop. The message lists the chain. |
| `LAZY_EAGER_PENDING` | An eager value was read before its hook ran. Read it in a hook declared after it, or in the test. |
| `LAZY_IN_CLEANUP` | A `test`-scoped value was first read while the test was cleaning up. Read it in the test or a hook before then. |
| `LAZY_BAD_CONTEXT` | `$.from(ctx)` was given something that is not the context object a test or hook receives. |
| `LAZY_READONLY` | A lazy value was assigned to. Use `$.override('key', …)` in a `describe`. |
| `LAZY_NO_RUNTIME` | The lazy exports were used outside a test file Provino runs. |
| `LAZY_TIMEOUT` | An async definition did not settle within its `timeout`. |

## `PROVINO_DIALECT_*`

A dialect add-on is its own package, installed beside `provino`. These come from `provino jest`, bare `provino` on a Jest project, and `run()` with `dialect: 'jest'`. They print as `Provino: <message>` with the command to run, and exit 1.

| Code | Meaning and what to do |
| --- | --- |
| `PROVINO_DIALECT_NOT_INSTALLED` | The add-on is not installed. Run the `pnpm add -D @provino/dialect-jest@<version>` line in the message. |
| `PROVINO_DIALECT_VERSION_MISMATCH` | The add-on and `provino` are different versions. They are one release: install the add-on at `provino`'s version. |
| `PROVINO_DIALECT_OTHER_PROVINO` | The add-on's `provino` peer is another copy than the one running: a global install or `pnpm dlx` beside the project's. Two copies would be two engines. Run the project's own `provino`. |
| `PROVINO_DIALECT_NO_PEER` | The add-on has no `provino` installed to attach to. Install `provino` in the project. |

## Codes in a run's own output

These come from the run, not from your command line. They show in a test file's failure or in a reporter.

| Code | Meaning and what to do |
| --- | --- |
| `ORCH_LOCATION_FILE_NOT_FOUND` | A `file:line` filter names a file the run did not find. |
| `ORCH_GLOBAL_SETUP_FAILED` | A global setup or teardown hook threw, or is not a function. The `caused by` is what it threw. The run ends with a failure exit code before any file runs. |
| `ORCH_WORKER_EXITED` | The worker running a file died (a segfault, a call to `process.exit`, a kill). The file is `crashed` and its message says how the worker ended. |
| `ORCH_WORKER_START_TIMEOUT` | A worker did not start in time. |
| `ORCH_BAD_ENVIRONMENT` | A file's test environment can't be loaded or can't run at the file's isolation tier. The message names the environment as `<module>#<export>` and what is wrong, for example `The environment <module>#<export> supports the realms ["worker"], not 'context', which the isolation tier 'realm' needs`. That one is a file on Provino's own `jsdom` or `happy-dom` raised to `realm` by an `@provino-isolate realm` docblock (or by a tier the results cache learned): the config is fine, since only the project's own `isolation` is checked when it loads, and the file fails. Those environments run in the worker's realm only: remove the docblock, or run the file on `node`. The other way round, a file of a `dialect: 'jest'` project at `isolation: 'none'` or `'registry'` whose `@jest-environment` docblock names any environment (`jsdom`, a package, a path, and `node` too, which the dialect resolves to `jest-environment-node`'s class) fails with `<file> asks for the environment "jsdom" in its docblock, which can't run at the isolation tier 'registry': …`: a Jest environment class runs a file only in a vm context of its own, the `realm` tier. Any `@jest-environment` docblock needs the `realm` tier. Leave `isolation` unset (a Jest-dialect project on `node` defaults to `realm`), or run the file under `provino jest`. Any other `ORCH_BAD_ENVIRONMENT` from a docblock keeps its own message ("can't be imported", "is not an environment") with the file in front. |
| `ORCH_NO_TESTS` | A test file declares no test, and the dialect has no wording of its own (Jest's is its own text). |
| `LOADER_TRANSFORM_FAILED` | Provino could not transform a TypeScript or JSX file; the message carries the compiler's diagnostic and position. Fix the syntax error it names. |
| `HOIST_NOT_TOP_LEVEL` | A `mock` or `unmock` that must be hoisted is not at the top level of the file (it is inside a function or a block). Move it to the top level. |
| `HOIST_NESTED` | A hoisted call is inside another hoisted call's arguments. Both run before anything else in the file, so move one out. |
| `HOIST_EXPORTED` | The result of a hoisted call is exported. It returns nothing: export something else. |
| `HOIST_FACTORY_OUT_OF_SCOPE` | A hoisted mock's factory refers to a variable declared outside it. Build the value inside the factory. |
| `HOIST_FACTORY_NOT_FUNCTION` | A hoisted mock's second argument is not an inline function. |
| `ENV_JSDOM_NOT_INSTALLED` | `environment: 'jsdom'` needs the `jsdom` package (the message gives the supported versions). Install it as a dev dependency. |
| `ENV_HAPPY_DOM_NOT_INSTALLED` | `environment: 'happy-dom'` needs the `happy-dom` package. Install it as a dev dependency. |
| `SNAPSHOT_NO_PRINTER` | A snapshot was asserted in a project whose policy names no snapshot printer. |
| `TIMERS_LEGACY_UNSUPPORTED` | `legacyFakeTimers: true` was asked of a fake clock built from `@provino/timers` over a policy that has legacy timers but given no legacy implementation. No project can meet it: `provino jest` has legacy timers, and Vitest and native projects ignore the option. |

The `ORCH_*` and `HOIST_*` codes are plain string codes: a script should match a code it knows and treat any other as "other".

### Test runtime codes

These fail the test, hook or file they are raised in. The message names what went wrong.

| Code | Meaning and what to do |
| --- | --- |
| `CORE_TIMEOUT` | A test, hook or teardown ran past its timeout. Make it faster, or give it a longer `timeout`. |
| `CORE_CANCELLED` | The file was cancelled (a `--bail` stop, or the run was interrupted). Tests not yet run are skipped with the reason `cancelled`. |
| `CORE_NON_PROMISE_RETURN` | A test function returned a value that is not a promise. Return nothing, or a promise. |
| `CORE_EXPECTED_FAILURE` | A `.failing` or `.fails` test passed. Remove the modifier. |
| `CORE_ASYNC_DESCRIBE` | A `describe` callback returned a promise. Collect synchronously: declare the tests in the callback, and do async work in a hook. |
| `CORE_DESCRIBE_RETURN_VALUE` | A `describe` callback returned a value. Return nothing. |
| `CORE_INVALID_EACH_TABLE` | A `.each` table is not a valid table. The message says why; the test is one failing test. |
| `CORE_NESTED_REGISTRATION` | `describe`, `test` or a hook was called inside a running test. Declare them at collection time. |
| `CORE_LATE_REGISTRATION` | A test or hook was registered after collection ended (from a timer or a promise the file left behind). |
| `CORE_ONLY_NOT_ALLOWED` | `.only` was used on CI. Remove it. |
| `CORE_TEST_CALLBACK_CONTEXT` | `onTestFinished` or `onTestFailed` was called outside a test, or inside one of those callbacks. |
| `CORE_INVALID_ARGUMENT` | An argument has the wrong shape: a non-function hook, a bad `retry` option, a `-t` pattern that is not a regular expression. The message names it. |
| `CORE_DEFINITION_PARSE` | A function that reads fixtures has a first parameter they cannot be read from. Destructure the first parameter. |
| `CORE_DEFINITION_DEPENDENCY` | A fixture cannot be built from what it reads: a cycle, a narrower or unknown scope, a missing key. The message names the keys. |
| `CORE_DEFINITION_ACCESS` | A fixture was read where there is no context to read it from (a plain suite hook). |
