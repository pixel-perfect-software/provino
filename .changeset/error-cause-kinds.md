---
"provino": patch
"@provino/dialect-jest": patch
"@provino/types": patch
"@provino/core": patch
---

`provino jest` prints an error's `cause` in a failure message only when it is a string or an error, as Jest does, at every step of a chain. A cause that is `null`, a number or a plain object no longer adds `[cause]: null` or `[cause]: [object Object]`.
