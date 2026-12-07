---
"@provino/dialect-jest": patch
"provino": patch
---

`provino jest` closes a test's passing-assertion count where Jest reads it, two microtask turns into `test_done`. An assertion a promise chain makes after the test's last function returned now counts in that test when it lands as soon as it does under Jest (up to about 14 hops after a sync body, more under an environment with `handleTestEvent`), instead of only within the first few turns. The new `boundaryTurns.assertionCountRead` key is `0` for native and Vitest projects, which are unchanged.
