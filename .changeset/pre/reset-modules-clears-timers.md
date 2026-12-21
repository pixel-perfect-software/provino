---
"provino": patch
"@provino/dialect-jest": patch
---

`jest.resetModules()` also does what Jest's runtime does after it resets the registry: it calls `mockClear` on every mock function that is an enumerable own value of the global (a legacy fake timer's timer functions among them), and drops the pending timers, intervals and immediates of the legacy fake timers. Modern fake timers keep their pending timers, as in Jest, and `jest.isolateModules` clears nothing.
