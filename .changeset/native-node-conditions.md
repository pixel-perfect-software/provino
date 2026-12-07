---
'provino': patch
---

A native project (`provino run` with no dialect) resolves a node environment's packages with the conditions Node itself uses (`node`, `node-addons` unless `--no-addons`, `module-sync` while `require(esm)` is on, and each `--conditions` flag's), not `node` alone. A test file's import and a package Node loads natively now pick the same build of a dual package, so nothing is evaluated per file to make them agree: a package whose dependencies name `module-sync` or `node-addons` stays shared by the worker, and no package's closure is walked to look for one. A DOM environment keeps `browser`. A package named in `setupFiles` resolves with the same conditions as the tests' imports, so a setup file and a test share one copy of it.
