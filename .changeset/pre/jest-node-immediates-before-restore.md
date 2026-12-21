---
"provino": patch
"@provino/dialect-jest": patch
---

Under the Jest dialect, the Node `setImmediate` callbacks a test file leaves pending (the real timers a library takes from `node:timers`, such as a UI framework's `act`) now run before the file's globals are put back, so they find the globals its setup files set, as they do in Jest's test context. Native and Vitest runs are unchanged.
