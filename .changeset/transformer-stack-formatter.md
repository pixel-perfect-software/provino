---
'provino': patch
---

A Jest transformer that sets a global `Error.prepareStackTrace` or `Error.stackTraceLimit` as it loads (an old compiler whose formatter keeps a Node error's `[ERR_X]` in the header, adds a trailing newline and maps every frame through its own last source map) no longer reaches the tests under `provino jest`, whether the worker loaded it, a global setup loaded it in the same process (`-i`, or a single test file), or a project `testEnvironment` loaded through it: their stacks keep the header and frames they have under Jest. A stack limit a transformer sets while it transforms a file no longer reaches the tests either. A formatter it sets while it transforms a file still formats that file's errors, as under Jest, and no later file's.
