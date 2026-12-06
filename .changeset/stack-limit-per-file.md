---
'provino': patch
---

A package that raises `Error.stackTraceLimit` as it loads (a compiler that sets it to Infinity) now raises it for its own test file only. Each file starts at the project's limit again (Jest's 100 under `provino jest`), so a later file's errors no longer carry thousands of stack lines.
