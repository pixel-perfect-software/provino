---
'provino': patch
---

Under `provino jest`, a module that asks for the builtin `process` (`require('process')`, `require('node:process')` or `import process from 'node:process'`) now gets the test file's own `process`, as in Jest. Before, it got the worker's real one, so an environment variable a test set never reached it, and a `process.on('SIGINT')` or `process.exit` hook it added landed on the worker.
