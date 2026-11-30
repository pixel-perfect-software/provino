---
"provino": patch
---

Under `isolation: 'none'`, a file that leaves state in the worker's shared global, `process.env`, a built-in prototype or a shared module's exports, which the next file then starts with, now gets a warning naming the file and each value.
