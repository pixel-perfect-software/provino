# How Provino works

**One neutral core runs the tests.** It never asks which runner it's imitating. Every place where Jest and Vitest behave differently is a typed *policy* value supplied by a *dialect*, and each runner's API (`jest` or `vi`, `expect`, the globals) is that dialect's facade. A dialect is a value made of four things:
- policy values;
- a config reader;
- a command-line parser;
- those facades.

A native project names no dialect and runs on the neutral policy with Provino's own API. `provino jest` is the Jest dialect on the same core.

**A coordinator and a pool of workers.** The coordinator discovers the test files and orders them: files that failed last time first, then files with no history (the largest first), then the rest, longest first. That is Jest's order, and a native project uses it too. A shard is a contiguous cut by recorded time when there is a timings file. A pool of workers runs them. A worker is a child process, a worker thread, or the coordinator's own process. Behaviour crosses from the coordinator to a worker as a reference to a module, never as a function.

**Isolation.** Each file gets a fresh registry for your own modules and its own test environment. At the `registry` tier, third-party modules under `node_modules` are evaluated once per worker and shared. Under the `realm` tier, the file's modules run in a vm context of its own, as Jest's do, and every `node_modules` package is evaluated again for each file, as in Jest. Under the `process` tier, the file gets a worker of its own. The defaults: a native or Vitest project runs at `registry`; `provino jest` runs at `realm`; a `provino.config` with `dialect: 'jest'` runs at `realm` on the node environment and at `registry` on Provino's own jsdom and happy-dom, which run in the worker's realm only. A file can ask for a stricter tier with an `@provino-isolate` docblock, and the tier can be raised but never lowered; a file on Provino's own jsdom or happy-dom raised to `realm` fails with `ORCH_BAD_ENVIRONMENT`.

**Lazy variables.** They are neutral, so every dialect gets them. A worker puts the lazy runtime in a slot on `globalThis` (a `Symbol.for` key, not a global name) and removes it when it stops. `lazy` from `provino` is a thin function that reads the slot when it is called, so it adds almost nothing to the cost of `import 'provino'`: that import loads `dist/index.js` and one small chunk (the error class, the call-site marker and the slot reader), and none of the engine, the loader or the coordinator. See [lazy variables](lazy-variables.md).

**Transforms and caches.**
- Oxc compiles TypeScript and JSX. A Jest project's config can name its own transformers, which `provino jest` runs as Jest runs them.
- `mock` calls (`jest.mock` under the Jest dialect) are hoisted at compile time and substituted when modules load.
- Transformed code is cached on disk, and Node's compile cache and V8's code cache skip recompiling.

**Ground truth.** The values Provino claims match Jest 30.5 or Vitest 5.0 are checked against fixtures recorded from the real runners; `pnpm test --filter @provino/harness` runs the checks. A few values are still waiting for a recording. The tests also run real Jest beside Provino on the same projects and compare each test's result.

## One transformer per run

A project that names Jest transformers (`babel-jest`, `ts-jest` for the files Provino doesn't compile itself, `@swc/jest`, your own) gets one *transform service*: one thread of the coordinator to start, which loads each transformer and transforms for every worker, reading ahead in the order the files will run, and a few more threads (up to a third of the workers) while forked workers queue transforms behind busy ones; each thread loads the transformers. Workers read what it made from the transform cache directory, so a run with twelve workers builds a transformer's state at most four times, not twelve, and a warm run (every file cached) loads none of the transformers Provino recognises (`babel-jest`, `ts-jest`, `@swc/jest` and `esbuild-jest` in the versions it has read), whose cache keys it makes itself; a transformer it doesn't recognise is loaded once when the service starts. The service starts after your global setup, so what the setup writes to `process.env` is what the transformers see. A watch session or a process that runs more than once keeps a service for as long as the lockfile, `package.json`, the transformers' versions, their configuration files and the environment they read are as they were; when one changes, the next run starts a new service. If the service stops (or stops answering), the workers transform on their own and one `Provino: warning:` line says so. A native project starts none.
