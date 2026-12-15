# Migrating to Provino

Four ordered checklists, one for each way into Provino. Each step is short and links to the page that has the detail. Native (`provino run`) is the fastest path. `provino jest` trades that speed for running a Jest suite unchanged. Pick the path that matches where the suite is now.

| You have | Go to |
| --- | --- |
| A Jest project you want running on Provino today, unchanged | [Jest to `provino jest`](#a-jest-project-to-provino-jest) |
| A Jest project whose test files you can edit | [Jest to native](#a-jest-project-to-native-provino-run) |
| A Vitest project (`provino vitest` isn't a supported path yet, see [compatibility](compatibility.md#not-in-place-yet)) | [Vitest to native](#a-vitest-project-to-native) |
| A `node:test` suite | [node:test to native](#a-nodetest-suite-to-native) |

The two Jest paths compose: run `provino jest` first, then move files to native one project at a time. A repository can hold both kinds of project, and the nearest config decides which one a directory is ([Finding the config](native.md#finding-the-config)). A leftover `jest.config.*` or `vitest.config.*` in a subdirectory can win over the `provino.config.*` above it, so remove it once that directory has moved.

## A Jest project to `provino jest`

Nothing in the project changes except the command.

1. **Install Provino and the Jest add-on at one version.** `pnpm add -D provino@rc @provino/dialect-jest@rc`. Without the add-on, or with one of another version, `provino jest` prints the install line with the version filled in and exits 1 ([Jest compatibility](compatibility.md)).
2. **Check it finds your tests, then run them.** `pnpm exec provino jest --listTests` should name the files `jest --listTests` names. Then run one file and the suite: `pnpm exec provino jest src/cart.test.ts`, `pnpm exec provino jest`. Provino reads your `jest.config.*`, transformers and snapshot files, and exits with Jest's codes.
3. **Move your scripts and editor over.** Jest's flags work as they are; a flag Provino can't run yet is refused by name, never ignored ([Troubleshooting](troubleshooting.md)). Point your editor's Jest command at `pnpm exec provino jest` (vscode-jest `jest.jestCommandLine`, neotest-jest `jestCommand`); [compatibility](compatibility.md) lists the editors it covers.
4. **Read the gap table once.** [Not in place yet](compatibility.md#not-in-place-yet) lists every difference. The one that most often matters: a `node_modules` package can keep its module state across a worker's files where Jest evaluates it again for each file.
5. **A project that uses `ts-jest`** has its TypeScript compiled by Provino without type checking, and ts-jest is never loaded. If a test depends on ts-jest's CommonJS output or its type errors, set `"provino": { "tsJest": "run" }` in `package.json` ([Compatibility](compatibility.md#what-stays-on-ts-jest)).
6. **If a result differs from Jest's,** run both on that one file and [open an issue](https://github.com/pixel-perfect-software/provino/issues) with both outputs.

## A Jest project to native (`provino run`)

There is no conversion command: a suite moves by editing its test files and config. [Coming from Jest](native.md#coming-from-jest) has the full mapping table for the `jest.*` calls, and [The config](native.md#the-config) the keys.

1. **Install.** `pnpm add -D provino@rc`. There is no add-on to install, and Jest's packages can go once the last Jest project is gone ([Install](native.md#install)).
2. **Write a `provino.config.ts`** with `defineConfig` from `provino/config`. It names no dialect. These keys change name:

   | Jest config | Native config |
   | --- | --- |
   | `testMatch` | `include` (globs) |
   | `testPathIgnorePatterns` (regular expressions) | `exclude` (globs; a list you give replaces the default, so keep `**/node_modules/**`) |
   | `testEnvironment`, `testEnvironmentOptions` | `environment` (`node`, `jsdom` or `happy-dom`), `environmentOptions` |
   | `setupFiles`, `setupFilesAfterEnv` | `setupFiles` |
   | `injectGlobals` (on by default in Jest) | `globals: true` (off by default natively) |
   | `testTimeout` | `timeouts.test` |
   | `moduleNameMapper` (regular expressions) | `resolve.aliases` (globs like `'@/*': './src/*'`) |
   | `collectCoverage`, `collectCoverageFrom`, `coveragePathIgnorePatterns` | `coverage.enabled`, `coverage.include` (a leading `!` leaves files out), `coverage.exclude` |
   | `coverageProvider`, `coverageReporters`, `coverageDirectory`, `coverageThreshold` | `coverage.provider` (`istanbul` or `v8`; `v8` is the default), `reporters`, `directory`, `thresholds` (same shape) |

   `projects` and `maxWorkers` keep their names, but a native project inherits nothing from the top level ([Projects](native.md#projects)). Any key native doesn't know is a usage error that names the nearest one, so the run tells you what is left. Details: [Coverage](native.md#coverage).
3. **Choose globals or imports,** then rename the `jest.*` calls: `import { describe, it, expect, fn } from 'provino'`, or `globals: true` and the types ([Globals](native.md#globals)). `mock`, `unmock`, `importActual`, `requireActual` and `lazy` are never globals. Mock types move from `@types/jest` to `Mock`, `Mocked` and the rest ([Typing mocks](native.md#typing-mocks)).
4. **Keep your snapshots.** The `.snap` format is Jest 30.5's, so a native run leaves unchanged files alone ([Snapshots](native.md#snapshots)). Run once with `--ci` and see which fail before running `-u`; the failure text is Provino's own.
5. **Know what has no native equivalent.** There is no native name for `jest.doMock`, `jest.setMock`, `jest.requireMock`, `jest.createMockFromModule`, `jest.deepUnmock` or `jest.enableAutomock`, and no config key for `automock`, `globalSetup`, `globalTeardown`, `snapshotSerializers` or `transform` (Oxc compiles TypeScript, TSX and JSX itself; build-time replacements go in [`define`](native.md#define)). `clearMocks` and `restoreMocks` aren't needed: native clears calls and restores spies between tests ([Mocks](native.md#mocks)). `jest.retryTimes` is a test's `retry` option, and `jest.setTimeout` is `timeouts` or a test's `timeout`. The `@jest-environment` docblock isn't read: use two projects with their own `environment`. The rest is in [Not there yet](native.md#not-there-yet).
6. **Run it** with `pnpm exec provino`. Narrow with a file pattern, or `-t` for a test name ([File arguments](native.md#file-arguments)). For a config error, [Troubleshooting](troubleshooting.md#native-projects) has the exit codes.

## A Vitest project to native

Provino does not read `vitest.config.*` for a native run: you write a `provino.config.ts`. `vi.*` has no object natively; each member is a name imported from `provino`.

1. **Install.** `pnpm add -D provino@rc` ([Install](native.md#install)). A `jsdom` or `happy-dom` project also needs that package, in the range [The config](native.md#the-config) gives.
2. **Write a `provino.config.ts`.** `include`, `exclude`, `environment`, `setupFiles`, `globals`, `define`, `projects`, `pool` and `maxWorkers` keep their names. The `exclude` default is replaced, not added to. `pool` takes `forks`, `threads` or `inline` (not `vmThreads` or `vmForks`). The rest:

   | Vitest | Native |
   | --- | --- |
   | `testTimeout`, `hookTimeout` | `timeouts.test`, `timeouts.hook` |
   | `alias`, `resolve.alias` | `resolve.aliases` |
   | `coverage.reporter`, `coverage.reportsDirectory` | `coverage.reporters`, `coverage.directory` ([Coverage](native.md#coverage)) |

3. **Fill in what Vite used to.** A Vite plugin or `vite.config.*` isn't part of a native run: what a plugin did (an alias, a `define`, a transform) has to be a config key, or be dropped. `import.meta.env.*` isn't set natively; give it through [`define`](native.md#define). Images, fonts and stylesheets import without processing ([Importing assets and styles](native.md#importing-assets-and-styles)). A per-file `@vitest-environment` docblock isn't read: put the files in a project with its own `environment` ([Projects](native.md#projects)).
4. **Rename the `vi.*` calls.**

   | Vitest | Native |
   | --- | --- |
   | `vi.fn`, `vi.spyOn`, `vi.isMockFunction`, `vi.mocked` | `fn`, `spyOn`, `isMockFunction`, `mocked` |
   | `vi.clearAllMocks`, `vi.resetAllMocks`, `vi.restoreAllMocks` | `mocks.clearAll()`, `mocks.resetAll()`, `mocks.restoreAll()` |
   | `vi.mock`, `vi.unmock`, `vi.importActual` | `mock`, `unmock`, `importActual` (import them: never globals; [Module mocks](native.md#module-mocks)) |
   | `vi.stubGlobal`, `vi.stubEnv`, `vi.unstubAllGlobals`, `vi.unstubAllEnvs` | the same names |
   | `vi.useFakeTimers`, `vi.advanceTimersByTime`, … | `timers.useFakeTimers`, `timers.advanceTimersByTime`, … ([Timers](native.md#timers)) |
   | `vi.resetModules` | `resetModules`, and `isolateModules` ([Resetting modules](native.md#resetting-modules)) |

   `vi.hoisted`, `vi.doMock`, `vi.importMock`, `vi.waitFor`, `vi.waitUntil` and `vi.setConfig` have no native name today. The rest of the test API keeps its names ([Writing tests](native.md#writing-tests)).
5. **Snapshots.** A Vitest `.snap` file starts with `// Vitest Snapshot v1, …`, and native expects Jest's header. Under `--ci` the file is an error (`SNAPSHOT_HEADER_MISMATCH`: "Outdated snapshot … the file's header is …"). In a run that may write, Provino rewrites the file with Jest's header, and entries whose text differs from Provino's printing fail. So run once with `--ci` to see the header error, then run without it and review the diff before committing ([Snapshots](native.md#snapshots)).
6. **Run it** with `pnpm exec provino` ([A first test](native.md#a-first-test)), then see [Not there yet](native.md#not-there-yet).

## A `node:test` suite to native

This is the shortest move: change the import and keep `node:assert`.

1. **Install.** `pnpm add -D provino@rc`, and add a `provino.config.ts` whose `include` matches your test files ([A first test](native.md#a-first-test)).
2. **Change the import** from `node:test` to `provino`, then rename what differs: [Coming from node:test](native.md#coming-from-nodetest) lists it (`before` and `after`, `t.after`, `skip`, `t.mock`, `concurrency`). `t.diagnostic` has no equivalent.
3. **Change the script.** Replace `node --test` with `pnpm exec provino`, and pass a pattern (a regular expression on the path) in place of a file glob ([File arguments](native.md#file-arguments)).

When something goes wrong in a native run, [Troubleshooting](troubleshooting.md#native-projects) has the errors and exit codes.
