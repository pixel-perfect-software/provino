---
"provino": patch
"@provino/config": patch
"@provino/dialect-vitest": patch
"@provino/orchestrator": patch
"@provino/types": patch
---

`provino vitest` supports `inject`: the values of the config's `test.provide` and of a global setup's `project.provide` (a global setup's value wins for a key both give) reach the tests, and an `injected: true` fixture reads its provided value over its default. A value that can't be cloned is refused with Vitest's text.
