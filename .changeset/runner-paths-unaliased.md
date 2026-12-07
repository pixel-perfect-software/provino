---
"provino": patch
---

A test file, setup file or global setup file the runner loads is now loaded as the file it names. The extension alias that sends an import of `./x.cjs` to a `./x.cts` beside it no longer applies to the runner's own absolute paths, so running `a.test.cjs` next to `a.test.cts` runs the `.cjs` code. Imports inside those files keep the alias.
