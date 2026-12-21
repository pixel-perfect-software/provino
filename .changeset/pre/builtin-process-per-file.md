---
'provino': patch
---

A module that asks for the builtin `process` (`require('process')`, `require('node:process')` or `import process from 'node:process'`) now gets the test file's own `process` wherever each file gets a copy of its own: under `provino jest`, as in Jest, and in a native project under `provino run`, whose default is a copy per file. Before, it got the worker's real one, so an environment variable a test set never reached it, and a `process.on('SIGINT')` or `process.exit` hook it added landed on the worker. Where the files share the worker's `process` (a Vitest project, or `jest-light-runner`), the builtin is still the worker's, even while a test has replaced the global `process`. A `node_modules` package that Node loads itself and the worker shares still gets the worker's `process` from Node's own `require`. Under isolation `none`, a module keeps the copy of the file that first loaded it.
