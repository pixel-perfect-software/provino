---
"provino": patch
"@provino/dialect-jest": patch
"@provino/dialect-vitest": patch
"@provino/orchestrator": patch
"@provino/policy": patch
"@provino/types": patch
---

`provino jest` sets `process.env.JEST_WORKER_ID` in every test file, as Jest does: `'1'` for a run in band, and for a pool the worker's number from 1 to the worker count, kept while the worker lives and taken again by the worker that replaces it. A project that detects a Jest host by this variable (a React Native styling library warns without it) no longer sees a missing one. `provino run` and the Vitest dialect set nothing.
