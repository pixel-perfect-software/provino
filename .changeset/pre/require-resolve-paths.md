---
'provino': patch
---

`require.resolve(name, { paths })` now looks the name up from each listed directory instead of from the requiring file. Under `provino jest` it follows Jest: a `moduleNameMapper` rule answers first, a relative directory is taken from the requiring file's directory, a bare name is also looked up in the directory itself, and a miss throws Jest's `Cannot resolve module '…' from paths […]` error. A project with no dialect follows Node's own `require.resolve`.
