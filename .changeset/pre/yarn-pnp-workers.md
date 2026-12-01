---
"provino": patch
"@provino/transform": patch
"@provino/resolver": patch
"@provino/loader": patch
"@provino/orchestrator": patch
---

Provino runs tests under Yarn Plug'n'Play. Every worker failed to start there because the transform pipeline and the resolver read the Oxc packages' versions with `module.findPackageJSON`, which resolves a bare name with Node's built-in lookup and never asks Yarn's loader. They now resolve each `package.json` the way their own imports are resolved. The loader's fallback for a shared external's subpath import finds a package's `package.json` the same way. A package that stops exporting `./package.json` keeps its version in the cache key. A worker whose start fails now reports that error for each file (once, not also as an unhandled error of the run), where it used to say only "The worker finished <file> without reporting its result".
