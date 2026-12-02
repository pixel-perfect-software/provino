---
"provino": minor
"@provino/core": minor
"@provino/orchestrator": minor
"@provino/types": minor
---

A bail checked after each test (the native policy's `bail`, and the Vitest dialect's) now stops the files that are running when the count is reached, not only the queued ones. Each running file is cancelled: its running test's body is given up and its signal aborted, and that test and every test left in the file end skipped with the new `skipReason: 'cancelled'` (a test that already failed keeps its failure, and no retry or repeat starts). Hooks, teardowns and callbacks still run. The file then ends as usual and is reported with what it ran, so the totals, the json report and the exit code agree. A test that loops synchronously can't hear the cancel and runs to its end. Jest's bail, checked after each file, is unchanged. A file that was about to start when the count was reached is not sent at all. New: `RunFileOptions.signal` in `@provino/core` (a file's cancel, from the moment `runFile` is called) and `Pool.cancelRunning(reason)` in `@provino/orchestrator`.
