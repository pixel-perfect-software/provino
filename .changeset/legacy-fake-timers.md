---
"provino": patch
"@provino/dialect-jest": patch
"@provino/dialect-vitest": patch
"@provino/orchestrator": patch
"@provino/policy": patch
"@provino/timers": patch
"@provino/transform": patch
"@provino/types": patch
---

`provino jest` runs Jest's legacy fake timers. `legacyFakeTimers: true`, in the `fakeTimers` config (with or without `enableGlobally`) or in `jest.useFakeTimers({ legacyFakeTimers: true })`, installs Jest 30.5's legacy implementation: the timer functions are mock functions, `jest.runAllImmediates` runs the immediates, and the members legacy timers lack throw Jest's errors. With `resetMocks`, legacy timers enabled for every test are installed again after each reset, as Jest does, and `jest.setTimerTickMode` under them throws Jest's TypeError whatever it is given. The implementation loads only when a project asks for it. A file transformed while fake timers are installed no longer schedules a timer on them.
