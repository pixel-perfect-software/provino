<p align="center">
  <img src="assets/provino-mark.svg" width="128" height="128" alt="Provino logo: a tilted test tube holding a check mark, on an indigo-to-green tile" />
</p>

<h1 align="center">Provino</h1>

<p align="center">
  A fast, type-safe test runner for JavaScript and TypeScript.
</p>

<p align="center">
  <a href="https://github.com/pixel-perfect-software/provino/actions/workflows/ci.yml"><img src="https://github.com/pixel-perfect-software/provino/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <a href="https://www.npmjs.com/package/provino"><img src="https://img.shields.io/npm/v/provino/rc?label=npm" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/node-22.15%2B%20%7C%2024%2B-339933" alt="Node.js 22.15 or later, or 24 or later" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT" /></a>
</p>

A Provino project has a `provino.config.ts` and tests that `import { describe, it, expect, fn } from 'provino'`. The matchers, mocks, module mocks, fake timers, snapshots and lazy variables are Provino's own, and nothing from Jest or Vitest is installed or loaded. That is the fast path: a worker starts with less to load, and Provino is built not to redo work for every test file. Already on Jest? `provino jest` runs the suite as it is, so it keeps running while you move it to native. [Why Provino →](wiki/why-provino.md) · [Provino-native projects →](wiki/native.md)

<!-- capture: a real native run (a two-file project with a provino.config.ts and one snapshot), the final screen once the live footer is gone; taken with --reporter provino, since a pipe gets the default reporter -->
```console
$ pnpm exec provino
✅ src/checkout.test.ts · 1 test · 9ms
✅ src/cart.test.ts · 3 tests · 11ms

🎉 4 tests passed in 2 files · 115ms
🐢 slowest: src/cart.test.ts 11ms · src/checkout.test.ts 9ms
snapshots: 1 passed
```

On a terminal, Provino draws its own live view while the run goes. A pipe, CI and an editor get plain text, and an AI agent gets a compact report. [The output, its flags and the HTML report →](wiki/output.md)

## ✨ Features

- ⚡ **Built not to redo work:** workers are reused, transformed code is cached on disk, Node's compile cache and V8's code cache skip recompiling, and Oxc compiles TypeScript and JSX. [How it works →](wiki/how-it-works.md)
- 🧩 **A typed native API.** `import { describe, it, expect, fn } from 'provino'`, a `defineConfig` for the config, typed mocks and `test.extend` fixtures, with nothing from Jest or Vitest installed or loaded. [Provino-native projects →](wiki/native.md)
- 🦥 **Lazy variables,** RSpec style: `import { lazy } from 'provino'` for values that are built on first read, memoized per test and overridden in a nested `describe`. [Lazy variables →](wiki/lazy-variables.md)
- 🎭 **Mocks, module mocks and fake timers:** `fn`, `spyOn` and `replaceProperty`, a hoisted `mock` for modules, and `timers`.
- 📸 **Snapshots** in Jest's `.snap` format, with `-u`, `--ci` and inline snapshots.
- 📊 **Coverage** with `--coverage`: V8 or Istanbul, with the reports and thresholds the config's `coverage` key names.
- 👀 **Watch mode and sharding:** `--watch` reruns the files a change reaches on a pool that stays warm, and `--shard i/n` splits the files, by recorded time with `--timings`.
- 🤖 **Output for people, CI and agents:** Provino's own live view in a terminal (`--tree` and `--map` add a folder tree and a status map), annotations on GitHub Actions, a compact report under an AI agent, and a single-file HTML report.
- 🔁 **Runs your Jest suite as it is.** `provino jest` takes Jest's command line, config, matchers, mocks and snapshot files, works with vscode-jest and neotest-jest, and exits with Jest's exit codes. A flag it can't run yet is refused by name. [Jest compatibility →](wiki/compatibility.md)

Lazy variables look like this:

```ts
import { lazy } from 'provino'

const $ = lazy.let('user', () => ({ name: 'Ada' })).let('greeting', ({ user }) => `hello ${user.name}`)

describe('greeting', () => {
  it('reads what it needs', () => expect($.greeting).toBe('hello Ada'))

  describe('for Grace', () => {
    $.override('user', () => ({ name: 'Grace' }))
    it('sees the override', () => expect($.greeting).toBe('hello Grace'))
  })
})
```

## 📋 Requirements

- **Node.js** 22.15 or later, or 24 or later (24 recommended).
- **`provino jest` only:** a Jest project; Provino matches Jest 30.5's behaviour.

## 🚀 Install

Provino is a release candidate. Add it to the project (with `-w` at a pnpm workspace root):

```bash
pnpm add -D provino@rc
```

That is all a native project needs: it installs nothing from Jest. To run a Jest suite with `provino jest`, add the Jest add-on beside it, at the same version:

```bash
pnpm add -D provino@rc @provino/dialect-jest@rc
```

## 🧭 Getting started

### A native project

`pnpm exec provino init` writes the config and an example test that uses `lazy`, an override and `parent()`, and never overwrites a file. Or add a `provino.config.ts` and a test that imports from `provino`:

```ts
import { defineConfig } from 'provino/config'

export default defineConfig({ include: ['src/**/*.test.ts'] })
```

```ts
import { expect, fn, it } from 'provino'

it('records a call', () => {
  const f = fn()
  f('a')
  expect(f.mock.calls).toEqual([['a']])
})
```

```bash
pnpm exec provino            # run every test file
pnpm exec provino --watch    # rerun the files a change reaches
```

A `.ts` config loads on every supported Node ([how](wiki/native.md#the-config)). [Provino-native projects](wiki/native.md) has the config keys, the test API, mocks and watch mode.

### Coming from Jest

`provino jest` runs your Jest project as it is. Change the command, not the project:

```bash
pnpm exec provino jest --listTests        # the files it would run
pnpm exec provino jest src/cart.test.ts   # one file first
pnpm exec provino jest                    # the whole suite
```

It reads your `jest.config.*` and transformers, writes snapshot files as Jest does, and exits with Jest's codes. To move the suite to native, edit its test files: there is no conversion command. [Coming from Jest →](wiki/native.md#coming-from-jest) has the mapping, and [Jest compatibility →](wiki/compatibility.md) has what `provino jest` covers.

## ⌨️ Commands

| Command                           | Description                                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `provino init`                    | Write a `provino.config.ts` and an example test where no config is found; never overwrites a file                  |
| `provino [pattern…]`              | Run the project at the nearest config; a `provino.config.*` wins within a directory                                |
| `provino run [pattern…]`          | Run a native project from its `provino.config.*`; a pattern is a regular expression tried on each test file's path |
| `provino run --watch`             | Rerun the tests a change reaches; `--watchAll` reruns them all                                                     |
| `provino run --coverage`          | Collect coverage, as the config's `coverage` key says                                                              |
| `provino run --reporter <name>`   | Choose the output ([the list](wiki/output.md))                                                                     |
| `provino run --shard <i>/<n>`     | Run one shard; add `--timings <file>` to cut by recorded time                                                      |
| `provino --help`                  | Every command and option                                                                                           |
| `provino jest [flags] [patterns]` | Run a Jest project, with Jest's command line and exit codes                                                        |
| `provino jest --listTests`        | List the test files without running them                                                                           |
| `provino jest --watch`            | Rerun the tests a change reaches; `--watchAll` reruns them all                                                     |

## 🚧 Not in place yet

A native project has no `isolation: 'realm'` and no coverage from saved reports (`--merge-reports`) yet (all Planned), and `snapshotResolver` and `toMatchFileSnapshot` are Not planned. [Provino-native projects](wiki/native.md#not-there-yet) has the table.

Under `provino jest`, a flag Provino can't run yet is refused by name, and [Jest compatibility](wiki/compatibility.md) lists every gap. `provino vitest` runs much of a Vitest project's command line, but it isn't a supported path yet; a Vitest suite can move to [native](wiki/native.md).

If a native test gives a wrong result, or a test passes under Jest and fails under `provino jest`, please [open an issue](https://github.com/pixel-perfect-software/provino/issues).

## 📚 Learn more

- [Provino-native projects](wiki/native.md): the config, the test API, mocks, watch mode, and what isn't there yet.
- [Why Provino](wiki/why-provino.md): the problem, the goal, and the go/no-go bar.
- [Migrating to Provino](wiki/migrating.md): step-by-step checklists from Jest, Vitest and `node:test`.
- [Jest compatibility](wiki/compatibility.md): what `provino jest` runs as it is, and every gap.
- [Output](wiki/output.md): the terminal view, its flags, and the HTML report.
- [Lazy variables](wiki/lazy-variables.md): `lazy`, scopes, shared examples.
- [How it works](wiki/how-it-works.md)
- [Troubleshooting](wiki/troubleshooting.md)

## 🤝 Contributing

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) to get started.

## 💸 Support this project

<a href="https://www.buymeacoffee.com/tylernrobertson" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-blue.png" alt="Buy Me A Coffee" height="50" width="217" /></a>

## 📝 License

MIT © [Tyler Robertson](https://github.com/TylerNRobertson) @ [Pixel Perfect Software Inc.](https://github.com/pixel-perfect-software). See [LICENSE](LICENSE) for details, and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for the code Provino includes from Jest, Vitest and others.
