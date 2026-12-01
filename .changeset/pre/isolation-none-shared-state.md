---
"provino": patch
"@provino/types": patch
---

Under `isolation: 'none'`, a file that leaves state in the worker's shared global, `process.env`, a built-in prototype or a shared module's exports, which the next file then starts with, now gets a warning naming the file and each value. A key a package adds as it is first required, and a key put back as `undefined`, are not reported, and the check never fails a file. `Loader` gains the optional `sharedModules()` member (`SharedModules`, `SharedModule`).
