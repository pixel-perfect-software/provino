---
"provino": patch
"@provino/types": patch
"@provino/expect": patch
"@provino/policy": patch
"@provino/orchestrator": patch
"@provino/dialect-jest": patch
"@provino/dialect-vitest": patch
---

An assertion that lands after its test has ended (an unawaited `.resolves`/`.rejects` that settles later, or an assertion in a timer or callback the test left behind) now counts in the test running when it lands under `provino jest`, as Jest 30.5.2 counts it: that test's passing count, `expect.assertions(n)` and `expect.hasAssertions()` include it, and one that lands between tests reaches the next test to end. With several concurrent tests running it stays in its own test, so concurrent tests never count each other's. A native project keeps such an assertion out of every count. New: `ExpectPolicy.lateAssertionCounts` (`'drop' | 'running-test'`) in `@provino/types`, and `StateSource.begin` and `StateSource.live` in `@provino/expect`.
