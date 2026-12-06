---
'provino': patch
'@provino/dialect-jest': patch
---

Under `provino jest`, a test file's `require('vm')` or `import … from 'node:vm'` now runs `vm.runInThisContext`, `Script#runInThisContext` and `vm.compileFunction` (without a `parsingContext`) in one context per worker that holds Node's globals, apart from the test's own global, as Jest runs them in its worker's main context. Before, they ran on the test's global, so code that ran `Object.assign(global, helpers)` there replaced the test's `it`, and a helper that called `it` then called itself until the stack overflowed. A value written there stays for the worker's later files, as in Jest. A `Script` made from the served `vm` is still a `vm.Script`. A `node_modules` package that Node loads itself still gets Node's own `vm`. Native and Vitest projects keep Node's `vm`.
