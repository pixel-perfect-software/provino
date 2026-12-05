---
'provino': patch
---

A Jest `resolver` that is an ES module with only a named `sync` export (or a default object with `sync`) now loads under `provino jest`, as in Jest. A resolver with only an `async` hook no longer fails and keeps the default resolution for `require`.
