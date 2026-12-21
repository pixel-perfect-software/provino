---
"provino": patch
"@provino/dialect-jest": patch
---

`provino jest` now applies the `automock` and `unmockedModulePathPatterns` config keys. With `automock: true`, every module a test file, a setup file or a `setupFilesAfterEnv` file requires is automocked unless it is unmocked, as in Jest, except Node built-ins; a module whose resolved path matches `unmockedModulePathPatterns` stays real. The "read but not applied" warnings for both keys are gone, except under `jest-light-runner`, which has no module registry to mock in and still warns.
