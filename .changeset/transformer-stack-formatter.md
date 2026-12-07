---
'provino': patch
---

A Jest transformer that sets a global `Error.prepareStackTrace` or `Error.stackTraceLimit` as it loads (an old compiler whose formatter keeps a Node error's `[ERR_X]` in the header, adds a trailing newline and maps every frame through its own last source map) no longer reaches the tests under `provino jest`: their stacks keep the header and frames they have under Jest. A stack limit a transformer sets while it transforms a file no longer reaches the tests either; a formatter it sets then still formats that file's errors, as under Jest.
