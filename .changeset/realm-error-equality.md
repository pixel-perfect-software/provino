---
"@provino/expect": patch
"provino": patch
"@provino/dialect-jest": patch
---

Under `provino jest`, `expect(error).toEqual(new Error('…'))` passes in a test file at the `realm` tier when the two errors have the same message, whatever extra own properties one has, as in Jest, where it failed.
