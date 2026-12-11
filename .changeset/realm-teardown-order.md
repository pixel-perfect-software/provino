---
"provino": patch
"@provino/dialect-jest": patch
"@provino/orchestrator": patch
"@provino/types": patch
---

A Node immediate a `provino jest` file leaves pending now runs after its environment's teardown, as in Jest, instead of before it. The unused `perFileModules` field of the environment teardown report is gone.
