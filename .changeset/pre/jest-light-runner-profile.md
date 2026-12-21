---
"provino": patch
"@provino/dialect-jest": patch
"@provino/loader": patch
"@provino/core": patch
"@provino/orchestrator": patch
"@provino/types": patch
"@provino/policy": patch
"@provino/dialect-vitest": patch
---

`provino jest` now honours a Jest config's `runner: 'jest-light-runner'` (and `'jest-light-runner/child-process'`): each test file is imported with Node's own `import()`, as that runner does, so packages resolve with Node's conditions and interop, a package's `"type"` decides its module format, an ES-only package with top-level await loads, test titles built from a function's source keep its text, and no test or hook times out, not even one given its own timeout (the global `jest` has no `setTimeout` there, as in that runner). Setup files run once per worker, a setup file whose default export is a function has it called, hooks a setup file registers are dropped, a snapshot serializer a setup file adds applies to every test file, and a setup file that throws fails its test file while the next file sets the worker up again, as that runner does; a watch run starts such a project's workers fresh (with `--detectOpenHandles` too; with `-i` the files run in Provino's own process, as that runner runs them in Jest's), and the shared-state warning of isolation `none` stays quiet for it. Any other custom `runner` now fails with an error that names it, for a project that runs (one left out by `--selectProjects` or `--ignoreProjects` is not checked, and `--listTests` lists its files), instead of being ignored, and the Jest config keys Provino reads but does not apply yet (`automock`, `resetModules`, `unmockedModulePathPatterns`, `errorOnDeprecated`, `sandboxInjectedGlobals`, `runtime`, a non-circus `testRunner`) now warn when a project sets them.
