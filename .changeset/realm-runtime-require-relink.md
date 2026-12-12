---
"provino": patch
"@provino/loader": patch
---

A test file no longer fails to load because an earlier file in the same worker made a run-time `require` from a shared module. The module's next link walked every edge it had cached, run-time ones included, so an edge to a file that a virtual mock answered and a test then deleted failed every later file with `ENOENT`, and so did an edge to a file that failed to transform. Under the `realm` tier this hit every file after the first; under `registry` it hit an `import()` after `jest.resetModules()`. A later link now walks only the module's static imports and requires. A run-time edge fails only if it runs again, and a static dep that failed to transform is tried again at the next link, so a watch run recovers once the file is fixed.
