---
"provino": patch
"@provino/dialect-jest": patch
"@provino/dialect-vitest": patch
"@provino/loader": patch
"@provino/orchestrator": patch
"@provino/policy": patch
"@provino/types": patch
---

Under `provino jest`, the first line of an error's stack is `<name>: <message>`, as Jest writes it: `new Error('').stack` starts `Error: ` (it was `Error`), an error whose `name` was emptied reads `Error: <message>`, and Node's own coded errors no longer carry `[ERR_X]` after their name. A new policy key carries it, `ModulePolicy.stackHeader`; native and Vitest runs keep Node's header.
