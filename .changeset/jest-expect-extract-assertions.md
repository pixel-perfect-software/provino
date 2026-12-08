---
"provino": patch
"@provino/dialect-jest": patch
---

Under `provino jest`, the `expect` that `@jest/expect` and the globals serve now has `extractExpectedAssertionsErrors`, as Jest's does: it returns one entry for each `expect.assertions(n)` not met and each `expect.hasAssertions()` with none made, and resets the four assertion counters. A jest-circus adapter calls it at the end of a test, and without it the call threw `extractExpectedAssertionsErrors is not a function`.
