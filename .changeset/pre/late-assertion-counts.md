---
"provino": patch
"@provino/types": patch
"@provino/core": patch
"@provino/expect": patch
"@provino/policy": patch
"@provino/orchestrator": patch
"@provino/dialect-jest": patch
"@provino/dialect-vitest": patch
---

An assertion that lands after its test has ended (an unawaited `.resolves`/`.rejects` that settles later, or an assertion in a timer or callback the test left behind) now counts in the test running when it lands under `provino jest` and the Vitest dialect, as Jest 30.5.2 and Vitest 5.0.5 count it: that test's passing count, a failure held back for it (`expect.soft`, a matcher's `dontThrow()`), and `expect.assertions(n)`/`expect.hasAssertions()` called then all apply to it, and so does an assertion from a timer a `beforeAll`, a describe body or the module scope left. One that lands between tests reaches the next test to end under `provino jest`. With several concurrent tests running it stays in its own test, so concurrent tests never count each other's. A test's `onTestFinished` and `onTestFailed` callbacks are still its own: a soft failure there fails it. A native project keeps such an assertion out of every count. New: `ExpectPolicy.lateAssertionCounts` (`'drop' | 'running-test'`) in `@provino/types`; `Runtime.onAttemptEnd` in `@provino/core`; `StateSource.begin`, `end` and `live` and the `AttemptRun` type in `@provino/expect`.
