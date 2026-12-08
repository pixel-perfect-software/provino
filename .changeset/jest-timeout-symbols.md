---
"provino": patch
"@provino/core": patch
"@provino/dialect-jest": patch
"@provino/orchestrator": patch
"@provino/types": patch
---

Under `provino jest`, `jest.setTimeout(ms)` also writes `globalThis[Symbol.for('TEST_TIMEOUT_SYMBOL')]`, and each file's global carries jest-circus's state object under its own `JEST_STATE_SYMBOL` with `testTimeout` from the config, as Jest does. A library that reads the timeout from there (a property-testing integration) finds it instead of warning and keeping the default.
