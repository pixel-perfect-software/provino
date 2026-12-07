---
'provino': patch
---

A snapshot mismatch inside a `test.failing` test now throws at the call under `provino jest`, as in Jest, instead of being held until the test ends. A `.failing` test whose snapshot mismatch goes uncaught now passes, as in Jest (it failed before), and one that catches the mismatch fails with "Failing test passed".
