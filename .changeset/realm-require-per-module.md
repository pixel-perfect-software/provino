---
"@provino/loader": patch
---

A module's `require` no longer makes Node's own `require` of the module's path each time the module is evaluated; it makes one only when `require.resolve.paths` needs Node's answer. A test file whose modules are evaluated in its own context (every package it reaches, hundreds of modules a file) does less work per file. `require.cache`, `require.extensions` and `require.resolve.paths` give the same values as before.
