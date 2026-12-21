---
'provino': patch
'@provino/dialect-jest': patch
---

Under `provino jest`, `jest.resetModules()` now reaches packages in `node_modules`, as in Jest: after a reset, and inside `jest.isolateModules` and `jest.isolateModulesAsync`, a package a test file requires is evaluated again with fresh module state, along with its dependencies. Before, a reset emptied only the project's own modules, so a command-line package that registers its options on a shared default program failed on its second load with a "conflicting flag" error. Builtins and native addons stay shared, and a file that never resets pays nothing.
