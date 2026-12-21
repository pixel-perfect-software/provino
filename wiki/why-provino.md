# Why Provino

Most of the time a large Jest suite spends isn't spent running tests. It goes on work repeated for every test file:
- evaluating the module graph again, `node_modules` included;
- building the test environment again and re-running setup files;
- pushing source through Babel.

Jest gives each file a fresh module environment that nothing can share. That's what makes its isolation safe, and also what makes big suites slow.

The faster runners each ask you to change something first:
- **Vitest** needs Vite and has its own API (`vi`, its own config, different defaults), so moving a large Jest suite over is a migration.
- **Bun's test runner** needs the Bun runtime.
- **Node's built-in `node:test`** has no `expect`, and its module mocks are still experimental.

**Provino aims to be a fast runner, and a way for the suites you already have to get there.** A project runs on Provino natively: a `provino.config.ts`, `import { describe, it, expect, fn } from 'provino'`, and Provino's own matchers, mocks, timers, snapshots and lazy variables, with nothing from Jest or Vitest installed or loaded. It has a typed API, a config that names the key you mistyped, a watch mode that stays warm, and output built for people, CI and agents. [Provino-native projects](native.md) is the guide.

A suite already on Jest doesn't have to port first. `provino jest` runs it as it is: you keep your config, command line, matchers, snapshot files and exit codes, and the suite gets onto the same engine. Moving its tests to native is then an edit you make when you choose to ([Coming from Jest](native.md#coming-from-jest)), not a condition of using Provino. [Jest compatibility](compatibility.md) says what `provino jest` covers.

Provino aims to be faster through the way it's built, without giving up isolation:

- **Your modules are fresh in every test file; `node_modules` isn't.** Each file gets a new registry for your own code, while third-party modules are evaluated once per worker and shared. A file that needs everything fresh can ask for a stricter isolation tier with an `@provino-isolate` docblock.
- **Warm work is kept:**
  - workers are reused across files;
  - transformed code goes into a persistent cache;
  - Node's compile cache and V8's code cache skip recompiling.
- **Oxc compiles TypeScript and JSX instead of Babel.** Oxc is a Rust toolchain. Under `provino jest`, your project's own transformers (`babel-jest`, `@swc/jest`) still run when its config names them. A `ts-jest` rule is replaced by Oxc by default (type errors are not reported), and ts-jest still runs for the files and projects that need it.
- **Matching Jest is checked, not assumed.** Every place where Jest and Vitest behave differently is a typed policy value. Each value is checked against goldens recorded from the real Jest 30.5 and Vitest 5.0, and every deliberate difference is recorded.

## The bar

Provino's go/no-go line, on the reference suites:
- no slower than Jest on warm runs, on every suite;
- at least 90% of tests getting the same result as Jest.

Beside that line, each suite is also reported against a target of half of Jest's time warm and 80% cold. The target never decides the verdict.

Cold runs (every cache emptied first) are reported for each suite and never decide the verdict. A cold run that fails or has no result still fails the check. At 1.0, a cold run (no cache, as in a fresh CI job) on some large React projects that use `babel-jest` or `@swc/jest` is slower than Jest; closing that gap is planned after 1.0. Two of Provino's own targets are not met at 1.0 either, and both are planned after it: in watch mode, a rerun on a large project starts later after a save than the target of 150 ms ([watch mode](native.md#watch-mode)), and the live view on a terminal costs a little more time and CPU than the target of 2% over the plain reporters ([a slow terminal](output.md#a-slow-terminal)).

The line is judged by two full runs on a quiet machine, on different days, that reach the same verdict. Numbers from a developer's laptop in between are signals, not results.

## After the bar

- RSpec-style lazy variables as the default way to define test values.
- A Rust core for discovery, resolution, transforms and scheduling.
