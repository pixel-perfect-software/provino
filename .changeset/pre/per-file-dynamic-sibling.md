---
"provino": patch
"@provino/loader": patch
---

A module of a package evaluated per test file that requires a file of its own package through a computed path (`name + '/src/plugin.js'`), which the import scan can't follow, now gets that file's per-file copy too, as Jest's per-file registry gives it. Before, it got the worker's shared copy, so state the sibling kept (a cache saying the package had initialised) carried over from the first file while the objects beside it were fresh, and the second file failed. Only the file that edge loads becomes per file; a computed require of another package keeps that package shared.
