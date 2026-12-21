---
"provino": patch
"@provino/dialect-jest": patch
"@provino/config": patch
"@provino/env-shared": patch
"@provino/orchestrator": patch
"@provino/types": patch
---

A Jest environment class (`jest-environment-jsdom`, `jest-fixed-jsdom`, a project's own) now runs a test file only in a vm context of its own, as Jest runs it, which is how `provino jest` runs every file. A `provino.config` with `dialect: 'jest'` that sets `isolation` to `none` or `registry` can no longer put one on the worker's global: a file with any `@jest-environment` docblock (`node` included, which resolves to `jest-environment-node`'s class) fails with `ORCH_BAD_ENVIRONMENT`, naming the file, the environment and the tier, and a project that names one at those tiers is refused when its config loads (`CONFIG_UNSUPPORTED`). A `runner: 'jest-light-runner'` project now ignores a `@jest-environment` docblock, as that runner does, so the file runs in the worker's Node global. `provino jest` on Jest's own runner, and native and Vitest projects, run as before.

`@provino/env-shared` drops the `populateGlobal` options and the helpers only the removed Jest adapter path used (`selfReferences`, `selfReferenceAccessors`, `nodeInternalKeys`, `ownKeysOnly`, `replaceableAccessors`, `keepStatics`, `callerFileName`, `linkWindowImpl`, `linkWindowIdentity`).
