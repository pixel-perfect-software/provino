---
'provino': patch
'@provino/dialect-jest': patch
---

Under `provino jest`, a workspace package's own files resolve by name as in Jest: every `package.json` with a `name` under `roots` (outside `node_modules`) is registered, and a `require('my-pkg/internal/file')` that normal resolution misses (the file is left out of the package's `exports`, or the package is not installed) is read from that package's directory. Before, such a require failed with "Cannot find module", and a setup file that made one failed every test file. A name two `package.json` files share prints Jest's haste collision warning and gets no fallback.
