---
"@provino/loader": patch
"provino": patch
---

A Jest project at the `realm` tier does less work per test file: a module's `require` no longer makes Node's own `require` of the module's path each time the module is evaluated. `require.cache`, `require.extensions` and `require.resolve.paths` give the same values as before.
