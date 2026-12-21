---
"provino": patch
"@provino/dialect-jest": patch
"@provino/expect": patch
---

Under `provino jest`, a failed assertion's error is a `JestAssertionError`, as Jest's is, where it was a `MatcherResultError` (its `constructor.name`, which `console.log` of the error prints). In a file run at the `realm` tier, that error and its `matcherResult`, `expect`, `test`, `describe` and the rest of the test API, the asymmetric matchers and `expect.getState()` are the file's own built-ins' instances, so `error instanceof Error` and `expect instanceof Function` hold in the test as in Jest. Native and Vitest projects are unchanged.
