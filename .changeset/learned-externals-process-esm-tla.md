---
"provino": patch
"@provino/loader": patch
---

A `node_modules` package evaluated again in each file of a worker (its first load read the file's window or test globals, or wrote a global) is now handled in three more cases. Under `--pool inline`, or several projects run in band, a later worker in the same process evaluates per file what an earlier worker learned, where it used to get the copy Node had evaluated for the earlier worker's file. An ES-module-only dependency that such a package's load evaluated follows it, as a CommonJS one already did, even when a shared package imports it too. A package whose module graph has top-level await, which no load can watch, is evaluated once in the first file that loads it and again in every later file, and a test file or helper that imports it now waits for it, also when the await is in another package it imports. A later worker in the same process also evaluates per file, from its second file, a package an earlier worker loaded without learning anything about it (a node project's worker before a jsdom one's), instead of keeping the copy made for the earlier worker's environment.
