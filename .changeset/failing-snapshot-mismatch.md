---
'provino': patch
---

A snapshot mismatch inside a `test.failing` test now throws at the call under `provino jest`, as in Jest, instead of being held until the test ends. A test that catches the mismatch no longer fails for it, so a `.failing` test that catches it fails with "Failing test passed", as in Jest.
