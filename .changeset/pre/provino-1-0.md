---
"provino": major
---

Provino 1.0: the native runner and its API are stable, and `provino jest` runs a Jest project as it is. Three gaps are known and planned after 1.0: a cold run (no cache) of some large React projects that use `babel-jest` or `@swc/jest` is slower than Jest, a watch-mode rerun on a large project starts later after a save than its target, and the live terminal view costs a little more than the plain reporters.
