---
"provino": patch
"@provino/dialect-jest": patch
"@provino/types": patch
---

Under `provino jest`, a todo test inside a describe retried with `jest.retryTimes(n, { entireDescribe: true })` reaches a reporter's `onTestCaseResult` once for each describe attempt, as in Jest, and a skipped or todo test's `invocations` counts the attempts.
