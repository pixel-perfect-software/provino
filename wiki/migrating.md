# Migrating to Provino

Four ordered checklists, one for each way into Provino. Each step is short and links to the page that has the detail, so nothing here repeats it. Pick the path that matches where the suite is now.

| You have | Go to | Speed or compat |
| --- | --- | --- |
| A Jest project you want running on Provino today, unchanged | [Jest to `provino jest`](#a-jest-project-to-provino-jest) | Compat: Jest's own config, matchers and snapshots load, so it is not the fastest path |
| A Jest project whose test files you can edit | [Jest to native](#a-jest-project-to-native-provino-run) | Speed: nothing from Jest is installed or loaded |
| A Vitest project | [Vitest to native](#a-vitest-project-to-native) | Speed. `provino vitest` isn't a supported path at 1.0 |
| A `node:test` suite | [node:test to native](#a-nodetest-suite-to-native) | Speed |

The two Jest paths compose: run `provino jest` first, then move files to native one project at a time. A repository can hold both kinds of project, and the nearest config decides which one a directory is ([Finding the config](native.md#finding-the-config)).

## A Jest project to `provino jest`

Nothing in the project changes except the command.

1. **Install Provino and the Jest add-on at one version.** `pnpm add -D provino@rc @provino/dialect-jest@rc`. Without the add-on, or with one of another version, `provino jest` prints the install line with the version filled in and exits 1 ([Jest compatibility](compatibility.md)).
2. **List what it would run.** `pnpm exec provino jest --listTests` should name the files `jest --listTests` names.
3. **Run one file, then the suite.** `pnpm exec provino jest src/cart.test.ts`, then `pnpm exec provino jest`. Provino reads your `jest.config.*`, your transformers and your snapshot files, and exits with Jest's codes.
4. **Move your scripts over.** Jest's flags work as they are. A flag Provino can't run yet is refused by name, never ignored: drop it, or keep Jest for that one run ([Troubleshooting](troubleshooting.md)).
5. **Check what differs.** Read the [gap table](compatibility.md#not-in-place-yet) once, in particular:
   - coverage under `coverageProvider: 'v8'` can differ from Jest's by a column in some function and branch positions, and the coverage HTML report isn't compared byte for byte;
   - `legacyFakeTimers: true` throws when a test installs the timers, so use the modern ones;
   - a `node_modules` package keeps its module state across a worker's files in some cases where Jest evaluates it again for each file;
   - code that jsdom runs inside the window (a `<script>` element, `window.eval`) sees a different `Object` and `Error` than Jest's.
6. **Check your editor.** vscode-jest and neotest-jest work with `provino jest` as the command. JetBrains' IDEs aren't covered yet.
7. **If a result differs from Jest's,** run both on that one file and [open an issue](https://github.com/pixel-perfect-software/provino/issues) with both outputs ([Troubleshooting](troubleshooting.md)).

## A Jest project to native (`provino run`)

There is no conversion command: a suite moves by editing its test files and config. [Coming from Jest](native.md#coming-from-jest) has the full mapping table. The steps:

1. **Install.** `pnpm add -D provino@rc`. There is no add-on to install, and Jest's packages can go once the last Jest project is gone ([Install](native.md#install)).
2. **Write a `provino.config.ts`** with `defineConfig` from `provino/config`. It names no dialect. Map the keys you had:

   | Jest config | Native config |
   | --- | --- |
   | `testMatch` | `include` |
   | `testPathIgnorePatterns` | `exclude` (a list you give replaces the default, so keep `**/node_modules/**`) |
   | `testEnvironment` | `environment`: `node`, `jsdom` or `happy-dom` |
   | `testEnvironmentOptions` | `environmentOptions` |
   | `setupFiles`, `setupFilesAfterEnv` | `setupFiles` |
   | `injectGlobals` | `globals: true` |
   | `testTimeout` | `timeouts.test` |
   | `moduleNameMapper` (path aliases) | `resolve.aliases` |
   | `projects` | `projects` |
   | `maxWorkers` | `maxWorkers` |

   Any other key is a usage error that names the nearest one, so the run tells you what is left ([The config](native.md#the-config), [Projects](native.md#projects)). `transform` has no key: Oxc compiles TypeScript, TSX and JSX itself. Build-time replacements go in [`define`](native.md#define), and images and stylesheets import without a `moduleNameMapper` ([Importing assets and styles](native.md#importing-assets-and-styles)).
3. **Choose globals or imports.** Either add `import { describe, it, expect, fn } from 'provino'` to each file, or set `globals: true` and add the types ([Globals](native.md#globals)). `mock`, `unmock`, `importActual`, `requireActual` and `lazy` are never globals: import them.
4. **Rename the `jest.*` calls.** `jest.fn` is `fn`, `jest.spyOn` is `spyOn`, `jest.mock` is `mock` (hoisted when it sits at the top level of the file), `jest.useFakeTimers` is `timers.useFakeTimers`, `jest.resetModules` is `resetModules`, and so on ([the table](native.md#coming-from-jest), [Mocks](native.md#mocks), [Module mocks](native.md#module-mocks), [Timers](native.md#timers)). Mock types move from `@types/jest` to `Mock`, `Mocked` and the rest, which are stricter in five places ([Typing mocks](native.md#typing-mocks)).
5. **Keep your snapshots.** The `.snap` format is Jest 30.5's, so a native run leaves unchanged files alone. Run once with `--ci` and see which snapshots fail before running `-u` ([Snapshots](native.md#snapshots)). The failure messages and diffs are Provino's own, not Jest's text.
6. **Move coverage.** The keys have short names ([Coverage](native.md#coverage)):

   | Jest | Native `coverage` |
   | --- | --- |
   | `collectCoverage` | `enabled` |
   | `collectCoverageFrom` | `include` (a leading `!` leaves files out) |
   | `coveragePathIgnorePatterns` | `exclude` |
   | `coverageProvider` (`babel`, `v8`) | `provider` (`istanbul`, `v8`; `v8` is the default) |
   | `coverageReporters` | `reporters` |
   | `coverageDirectory` | `directory` |
   | `coverageThreshold` | `thresholds`, in the same shape |

7. **Know what has no native equivalent.** These have no name in the native API today: `jest.doMock`, `jest.setMock`, `jest.requireMock`, `jest.retryTimes` (give the test a `retry` option instead) and `jest.setTimeout` (use `timeouts` or a per-test `timeout`). The per-file `@jest-environment` docblock isn't read natively either: use two projects with their own `environment`. Legacy fake timers, `snapshotResolver` and `toMatchFileSnapshot` are not planned, and `isolation: 'realm'` isn't available yet ([Not there yet](native.md#not-there-yet)).
8. **Run it.** `pnpm exec provino` runs the project at the nearest config. Narrow with a file pattern, or `-t` for a test name ([File arguments](native.md#file-arguments)). For a first run, fix errors in the order the output gives them; for a config error, [Troubleshooting](troubleshooting.md#native-projects) has the exit codes.

## A Vitest project to native

`provino vitest` runs much of a Vitest project's command line, but it isn't a supported path at 1.0, so this is the way across. Provino does not read `vitest.config.*` for a native run: you write a `provino.config.ts`.

1. **Install.** `pnpm add -D provino@rc` ([Install](native.md#install)). A `jsdom` or `happy-dom` project also needs that package, in the version range the config table gives.
2. **Write a `provino.config.ts`** with `defineConfig` from `provino/config` and map your `test` block:

   | Vitest | Native |
   | --- | --- |
   | `include`, `exclude` | `include`, `exclude` (the `exclude` default is replaced, not added to) |
   | `environment` | `environment`: `node`, `jsdom` or `happy-dom` |
   | `setupFiles` | `setupFiles` |
   | `globals: true` | `globals: true` |
   | `testTimeout`, `hookTimeout` | `timeouts.test`, `timeouts.hook` |
   | `alias`, `resolve.alias` | `resolve.aliases` |
   | `define` | `define` |
   | `projects` | `projects` |
   | `pool`, `maxWorkers` | `pool`, `maxWorkers` (top level) |
   | `coverage` (`provider`, `include`, `exclude`, `reporter`, `reportsDirectory`, `thresholds`) | `coverage` (`provider`, `include`, `exclude`, `reporters`, `directory`, `thresholds`) |

   An unknown key is a usage error that names the nearest one ([The config](native.md#the-config), [Coverage](native.md#coverage)).
3. **Fill in what Vite used to.** `import.meta.env.*` isn't set natively: give it through [`define`](native.md#define). Images, fonts and stylesheets import as in Vite without processing ([Importing assets and styles](native.md#importing-assets-and-styles)).
4. **Environments.** `happy-dom` is opt-in with `environment: 'happy-dom'`, and `jsdom` gets stand-ins for what it lacks. A per-file `@vitest-environment` docblock isn't read: put the files in a project of their own with its own `environment` ([Projects](native.md#projects)).
5. **Rename the `vi.*` calls.** There is no `vi` object; each member is a name imported from `provino` (or a global under `globals: true`):

   | Vitest | Native |
   | --- | --- |
   | `vi.fn`, `vi.spyOn`, `vi.isMockFunction`, `vi.mocked` | `fn`, `spyOn`, `isMockFunction`, `mocked` |
   | `vi.clearAllMocks`, `vi.resetAllMocks`, `vi.restoreAllMocks` | `mocks.clearAll()`, `mocks.resetAll()`, `mocks.restoreAll()` |
   | `vi.mock`, `vi.unmock`, `vi.importActual` | `mock`, `unmock`, `importActual` (import them: never globals). A factory is given `importOriginal` ([Module mocks](native.md#module-mocks)) |
   | `vi.stubGlobal`, `vi.stubEnv`, `vi.unstubAllGlobals`, `vi.unstubAllEnvs` | the same names |
   | `vi.useFakeTimers`, `vi.advanceTimersByTime`, … | `timers.useFakeTimers`, `timers.advanceTimersByTime`, … ([Timers](native.md#timers)) |
   | `vi.resetModules` | `resetModules`, and `isolateModules` ([Resetting modules](native.md#resetting-modules)) |

   `test.extend`, `test.each`, `test.for`, `onTestFinished`, `aroundEach`, `expect.soft` and `expect.poll` keep their names ([Writing tests](native.md#writing-tests)).
6. **Know what doesn't carry over.** `vi.hoisted`, `vi.doMock`, `vi.importMock`, `vi.waitFor`, `vi.waitUntil` and `vi.setConfig` have no native name today (`expect.poll` covers some of `waitFor`). Vite plugins, `vite.config.*` aren't part of a native run: what a plugin did (an alias, a `define`, a transform) has to be a config key, or be dropped.7. **Snapshots.** Native reads and writes Jest 30.5's `.snap` format ([Snapshots](native.md#snapshots)). Run once with `--ci` and review any that fail before running `-u`.
8. **Run it** with `pnpm exec provino` ([A first test](native.md#a-first-test)), then see [Not there yet](native.md#not-there-yet).

## A `node:test` suite to native

This is the shortest move: change the import and keep `node:assert`.

1. **Install.** `pnpm add -D provino@rc`, and add a `provino.config.ts` whose `include` matches your test files ([A first test](native.md#a-first-test)).
2. **Change the import** from `node:test` to `provino`; `describe` and `it` keep their names, and `node:assert/strict` still works inside a test ([Coming from node:test](native.md#coming-from-nodetest)).
3. **Rename what differs:** `before` and `after` are `beforeAll` and `afterAll`; `t.after(fn)` is `onTestFinished(fn)` (it runs last-registered first); `{ skip: 'why' }` is `it.skip` or `it.skipIf(condition)` and drops the reason text; `t.mock` is `fn` and `spyOn`; `{ concurrency }` is `describe.concurrent` or `it.concurrent`, capped at five at a time.
4. **Know what has no equivalent:** `t.diagnostic`.
5. **Change the script.** Replace `node --test` with `pnpm exec provino`, and pass a pattern (a regular expression on the path) in place of a file glob ([File arguments](native.md#file-arguments)).
6. **Take what node:test lacks, when you want it:** `expect` and its snapshots, module mocks, fake timers, watch mode and coverage ([Writing tests](native.md#writing-tests), [Watch mode](native.md#watch-mode)), and [lazy variables](lazy-variables.md).

When something goes wrong in a native run, [Troubleshooting](troubleshooting.md#native-projects) has the errors and exit codes.
