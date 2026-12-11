---
"@provino/dialect-jest": patch
---

The snapshot state a Jest matcher reads from `expect.getState().snapshotState` now has jest-snapshot's `clear(test)`, which jest-circus 30.5 calls when it retries a describe block, so a project that runs jest-circus inside a test no longer fails with `snapshotState.clear is not a function`.
