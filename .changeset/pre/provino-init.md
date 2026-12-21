---
"provino": minor
---

Add `provino init`. Where no Provino, Jest or Vitest config is found in the directory or a parent, it writes a `provino.config.ts` and `test/example.test.ts`, an example that uses `lazy`, an override and `parent()`; where one is found, it writes nothing. It never overwrites a file, and installs nothing. `init` is now a command word like `run`, `jest` and `vitest`, so `provino init` no longer runs tests whose path matches `init`; `provino run init` still does.
