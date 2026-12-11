---
"@provino/dialect-jest": patch
"@provino/types": patch
"provino": patch
---

The snapshot state a Jest matcher reads from `expect.getState().snapshotState` now has jest-snapshot's `clear(test)`, which jest-circus 30.5 calls when it retries a describe block, so a project that runs jest-circus inside a test no longer fails with `snapshotState.clear is not a function`. A snapshot taken while the matcher state names a test as `currentTestIdentity` (as an inner jest-circus does) is recorded as that test's, and `clear(test)` takes it back as Jest does: the counts, the stored snapshot and the name's counter, so a retried inner test takes the same key again and passes under `--ci`.
