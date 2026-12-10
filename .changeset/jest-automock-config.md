---
"provino": patch
"@provino/dialect-jest": patch
---

`provino jest` now applies the `automock` config key: with `automock: true`, every module a test file or a setup file requires is automocked unless it is unmocked, as in Jest, and the "read but not applied" warning for `automock` is gone.
