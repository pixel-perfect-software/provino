---
"@provino/dialect-jest": patch
"@provino/types": patch
"@provino/core": patch
"@provino/policy": patch
"provino": patch
---

`provino jest` closes a test's passing-assertion count where Jest reads it, two microtask turns into `test_done`, and checks `expect.assertions(n)` and `expect.hasAssertions()` at that same point. An assertion a promise chain makes after the test's last function returned now counts in that test, and meets those checks, when it lands as soon as it does under Jest (up to about 14 hops after a sync body, more under an environment with `handleTestEvent`). The new `boundaryTurns.assertionCountRead` and `expect.endOfTestChecks` keys keep native and Vitest projects as they were.
