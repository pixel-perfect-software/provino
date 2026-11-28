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

A Provino project has a `provino.config.ts` and tests that `import { describe, it, expect, fn } from 'provino'`. The matchers, mocks, module mocks, fake timers, snapshots and lazy variables are Provino's own, and nothing from Jest or Vitest is installed or loaded. That is the fast path: a worker starts with less to load, and Provino is built not to redo work for every test file. Already on Jest? `provino jest` runs that suite as it is, and is the way to move it to native. [Why Provino →](wiki/why-provino.md) · [Provino-native projects →](wiki/native.md)

<!-- capture: a real native run (a two-file project with a provino.config.ts and one snapshot), the final screen once the live footer is gone; taken with --reporter provino, since a pipe gets the default reporter -->
```console
$ pnpm exec provino
✅ src/checkout.test.ts · 1 test · 9ms
✅ src/cart.test.ts · 3 tests · 11ms

🎉 4 tests passed in 2 files · 115ms
🐢 slowest: src/cart.test.ts 11ms · src/checkout.test.ts 9ms
snapshots: 1 passed
```

On a terminal, Provino draws its own live view while the run goes. A pipe, CI, an editor and an AI agent get plain text, and a compact report under an agent. [The output, its flags and the HTML report →](wiki/output.md)

## ✨ Features

- ⚡ **Fast by design.** Provino doesn't redo work for every test file: workers are reused, transformed code is cached on disk, Node's compile cache and V8's code cache skip recompiling, and Oxc compiles TypeScript and JSX. [How it works →](wiki/how-it-works.md)
- 🧩 **A typed native API.** `import { describe, it, expect, fn } from 'provino'`, a `defineConfig` for the config, typed mocks and `test.extend` fixtures. Nothing from Jest or Vitest is installed or loaded. [Provino-native projects →](wiki/native.md)
- 🦥 **Lazy variables,** RSpec style: `import { lazy } from 'provino'` for values that are built on first read, memoized per test and overridden in a nested `describe`. [Lazy variables →](wiki/lazy-variables.md)
- 🎭 **Mocks, module mocks and fake timers:** `fn`, `spyOn` and `replaceProperty`, a hoisted `mock` for modules, and `timers`.
- 📸 **Snapshots** in Jest's `.snap` format, with `-u`, `--ci` and inline snapshots.
- 📊 **Coverage** with `--coverage`: V8 or Istanbul, with the reports and thresholds the config's `coverage` key names.
- 👀 **Watch mode** that reruns the files a change reaches, on a pool that stays warm.
- 🧵 **Sharding that balances:** `--shard i/n`, cut by recorded time with `--timings`.
- 🤖 **Output for people, CI and agents:** Provino's own live view in a terminal (`--tree` and `--map` add a folder tree and a status map), annotations on GitHub Actions, a compact report under an AI agent, and a single-file HTML report.
- 🔁 **Runs your Jest suite as it is.** `provino jest` takes Jest's command line, config, matchers, mocks and snapshot files unchanged, and exits with Jest's exit codes. A flag Provino can't run yet is refused by name, never silently ignored. [Jest compatibility →](wiki/compatibility.md)
- ✏️ **Your editor,** for a Jest suite: vscode-jest and neotest-jest, with `provino jest` as the Jest command.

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
- **For `provino jest` only:** a Jest project (Provino matches Jest 30.5's behaviour) and the `@provino/dialect-jest` add-on, which the next section installs. A native project needs neither.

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

Add a `provino.config.ts` and a test that imports from `provino`:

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

A `.ts` config needs Node 22.18 or later; on 22.15 to 22.17 use `provino.config.mjs` ([why](wiki/native.md#the-config)). [Provino-native projects](wiki/native.md) has the config keys, the test API, mocks and watch mode.

### Coming from Jest

`provino jest` runs your Jest project as it is. Change the command, not the project:

```bash
pnpm exec provino jest --listTests        # the files it would run
pnpm exec provino jest src/cart.test.ts   # one file first
pnpm exec provino jest                    # the whole suite
```

| Your project has                                   | Under `provino jest`                                                    |
| -------------------------------------------------- | ----------------------------------------------------------------------- |
| `jest.config.ts` (or `.js`, `.json`, a `jest` key) | Read and validated as Jest reads it, presets and `projects` included    |
| `jest --ci -t "checkout"`                          | `provino jest --ci -t "checkout"`                                       |
| `expect`, `jest.fn`, `jest.mock`                   | Jest's matchers and mock semantics, hoisting included                   |
| `__snapshots__/*.snap`                             | Read and written byte for byte as Jest writes them                      |
| `babel-jest`, `ts-jest`, `@swc/jest`               | Run as Jest runs them; with none, Oxc compiles TypeScript and JSX       |

To move the suite to native, edit its test files: there is no conversion command. Import `describe`, `it` and `expect` from `provino` (or set `globals: true` in the config), write `fn`, `spyOn` and `mock` where the tests had `jest.fn`, `jest.spyOn` and `jest.mock`, and use `timers.useFakeTimers()` for `jest.useFakeTimers()`. Snapshot files keep their format. [Coming from Jest →](wiki/native.md#coming-from-jest) has the whole mapping.

## ⌨️ Commands

| Command                              | Description                                                         |
| ------------------------------------ | ------------------------------------------------------------------- |
| `provino` or `provino run [pattern…]` | Run a native project from its `provino.config.*`; a pattern is a regular expression tried on each test file's path |
| `provino run --watch`               | Rerun the tests a change reaches; `--watchAll` reruns them all       |
| `provino run --coverage`            | Collect coverage, as the config's `coverage` key says                |
| `provino run -t <pattern>`          | Run only the tests whose full name matches                           |
| `provino run --reporter <name>`     | `provino`, `default`, `verbose`, `dot`, `agent`, `json`, `junit`, `github-actions` or `html` |
| `provino run --shard <i>/<n>`       | Run one shard; add `--timings <file>` to cut by recorded time        |
| `provino run -u`                    | Rewrite the snapshots that differ                                    |
| `provino --help`                    | Every command and option                                             |
| `provino jest [flags] [patterns]`   | Run a Jest project, with Jest's command line and exit codes          |
| `provino jest --listTests`          | List the test files without running them                             |
| `provino jest --showConfig`         | Print the config as Provino resolved it                              |
| `provino jest --clearCache`         | Remove Provino's cache                                               |
| `provino jest --shard=i/n`          | Run one shard; add `--timings <file>` to cut by recorded time        |
| `provino jest --watch`              | Rerun the tests a change reaches; `--watchAll` reruns them all       |
| `provino jest -o`                   | Run only the tests for files changed since the last commit           |

## 🚧 Not in place yet

In a native project, snapshot files with no test file aren't reported as obsolete, `snapshotResolver` and `toMatchFileSnapshot` don't exist, coverage from saved reports (`--merge-reports`) is planned, and so are the `happy-dom` environment and `isolation: 'realm'`. [Provino-native projects](wiki/native.md#not-there-yet) has the table.

Under `provino jest`, watch mode (`--watch`, `--watchAll`) works, except that `--coverage`, `--collectTests` and `--detectOpenHandles` are refused by name with it. [Jest compatibility](wiki/compatibility.md) has the full list. If a test passes under Jest and fails under `provino jest`, that's a bug: please [open an issue](https://github.com/pixel-perfect-software/provino/issues).

`provino vitest` is not available, and isn't planned yet: a Vitest project can move to native.

## 📚 Learn more

- [Provino-native projects](wiki/native.md): the config, the test API, mocks, watch mode, and what isn't there yet.
- [Why Provino](wiki/why-provino.md): the problem, the goal, and the go/no-go bar.
- [Jest compatibility](wiki/compatibility.md): running a Jest suite with `provino jest`: what works, and every gap.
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
