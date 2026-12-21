---
'provino': patch
---

A package that raises `Error.stackTraceLimit` as it loads (a compiler that sets it to Infinity) no longer leaves it raised for later files. When the project's policy sets a limit (the Jest dialect's 100, under `provino jest`), each file starts at that limit again, so a later file's errors no longer carry thousands of stack lines. A shared package that raises it as it loads is evaluated once per worker, so the first file that loads it sees the raised limit and a later file that also loads it starts at the policy's value. Native and Vitest runs, whose policy sets no limit, are unchanged.
