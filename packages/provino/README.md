<p align="center">
  <img src="https://raw.githubusercontent.com/pixel-perfect-software/provino/main/assets/provino-mark.png" width="128" height="128" alt="Provino logo: a tilted test tube holding a check mark, on an indigo-to-green tile" />
</p>

<h1 align="center">provino</h1>

<p align="center">
  A fast, type-safe test runner for JavaScript and TypeScript.
</p>

A Provino project has a `provino.config.ts` and tests that `import { describe, it, expect, fn } from 'provino'`. The matchers, mocks, module mocks, fake timers, snapshots and lazy variables are Provino's own, and nothing from Jest or Vitest is installed or loaded. That is the fast path: a worker starts with less to load, and Provino is built not to redo work for every test file. Already on Jest? `provino jest` runs that suite as it is, and is the way to move it to native. [Why Provino →](https://github.com/pixel-perfect-software/provino/blob/main/wiki/why-provino.md) · [Provino-native projects →](https://github.com/pixel-perfect-software/provino/blob/main/wiki/native.md)

This package is the one you install. It holds Provino's engine in one bundle, with the `provino` command. `provino jest` is optional: it also needs the Jest dialect, [`@provino/dialect-jest`](https://www.npmjs.com/package/@provino/dialect-jest), installed beside it at the same version.

## 🚀 Install

A release candidate. It needs Node 22.15 or later, or 24. Add it to the project (with `-w` at a pnpm workspace root):

```bash
pnpm add -D provino@rc
```

That is all a native project needs. To run a Jest suite with `provino jest`, add the Jest dialect beside it:

```bash
pnpm add -D provino@rc @provino/dialect-jest@rc
```

Without the dialect, or with one of another version, `provino jest` prints the command that installs the matching one and exits 1.

## 🧭 Getting started

### A native project

Add a `provino.config.ts` and a test that imports from `provino`. A `.ts` config needs Node 22.18 or later; on 22.15 to 22.17 use `provino.config.mjs` ([why](https://github.com/pixel-perfect-software/provino/blob/main/wiki/native.md#the-config)).

```ts
// provino.config.ts
import { defineConfig } from 'provino/config'

export default defineConfig({ include: ['src/**/*.test.ts'] })
```

```ts
// src/cart.test.ts
import { expect, fn, it } from 'provino'

it('records a call', () => {
  const f = fn()
  f('a')
  expect(f.mock.calls).toEqual([['a']])
})
```

```bash
pnpm exec provino          # run it
pnpm exec provino --watch  # rerun the files a change reaches
```

<!-- capture: a real native run (a two-file project with a provino.config.ts and one snapshot), the final screen once the live footer is gone; taken with --reporter provino, since a pipe gets the default reporter -->
```console
$ pnpm exec provino
✅ src/checkout.test.ts · 1 test · 9ms
✅ src/cart.test.ts · 3 tests · 11ms

🎉 4 tests passed in 2 files · 115ms
🐢 slowest: src/cart.test.ts 11ms · src/checkout.test.ts 9ms
snapshots: 1 passed
```

On a terminal, Provino draws its own live view while the run goes. A pipe, CI, an editor and an AI agent get plain text, and a compact report under an agent. [The output, its flags and the HTML report →](https://github.com/pixel-perfect-software/provino/blob/main/wiki/output.md)

[Provino-native projects →](https://github.com/pixel-perfect-software/provino/blob/main/wiki/native.md): the config, the test API, mocks, watch mode, and what isn't there yet.

### Coming from Jest

`provino jest` runs your Jest project as it is. Change the command, not the project:

```bash
pnpm exec provino jest --listTests        # the files it would run
pnpm exec provino jest path/to/a.test.ts  # one file first
pnpm exec provino jest                    # the whole suite
```

A flag Provino can't run yet is refused by name. Under `provino jest`, a pipe, CI, an editor, an AI agent, `--verbose` and `--watch` get Jest's text, byte for byte. Watch mode (`--watch`, `--watchAll`) works, except that `--coverage`, `--collectTests` and `--detectOpenHandles` are refused by name with it, and coverage from saved reports (`--merge-reports`) is planned. [Jest compatibility](https://github.com/pixel-perfect-software/provino/blob/main/wiki/compatibility.md) has the full list. If a test passes under Jest and fails under Provino, please [open an issue](https://github.com/pixel-perfect-software/provino/issues).

To move the suite to native, edit its test files: there is no conversion command. [Coming from Jest →](https://github.com/pixel-perfect-software/provino/blob/main/wiki/native.md#coming-from-jest) has the mapping.

## 📝 License

MIT © [Tyler Robertson](https://github.com/TylerNRobertson) @ [Pixel Perfect Software Inc.](https://github.com/pixel-perfect-software). `provino` includes code from Jest, Vitest and others, under their own MIT licenses; see `THIRD_PARTY_NOTICES.md` in this package.
