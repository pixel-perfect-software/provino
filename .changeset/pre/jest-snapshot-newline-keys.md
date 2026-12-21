---
"provino": patch
"@provino/dialect-jest": patch
"@provino/expect": patch
"@provino/orchestrator": patch
"@provino/policy": patch
"@provino/snapshot": patch
"@provino/types": patch
---

Under `provino jest`, a snapshot of a test whose name holds a line break (`\n`, `\r\n` or `\r`, from a template literal, a `test.each` row or a hint) has the key Jest 30 writes, with each break escaped, so a `.snap` written by Jest is read as Jest reads it. Before, the key held the break as it was: every such snapshot in a Jest `.snap` was reported obsolete, and the test wrote a new one, or failed with "New snapshot was not written" under `--ci`. Reading a stored key back to its test's name, which decides whether a skipped test's snapshots are obsolete, is now Jest's too. A new policy key, `SnapshotPolicy.keyToTestName`, carries that reading beside `key`; native and Vitest `.snap` keys are unchanged.
