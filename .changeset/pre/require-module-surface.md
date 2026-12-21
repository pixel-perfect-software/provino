---
"provino": patch
"@provino/loader": patch
"@provino/types": patch
"@provino/policy": patch
"@provino/dialect-jest": patch
"@provino/dialect-vitest": patch
---

`require.resolve` of a builtin answers the name as written (`fs` stays `fs`, `node:fs` stays `node:fs`), as Node and Jest do. Under `provino jest`, `require('module')` is a class extending Node's `Module` whose `createRequire` loads through the test file's module registry (a module it loads is the one the file's own `require` gives, and a mock applies through it), and `require.resolve.paths` answers as Jest's does: `null` for a builtin, the file's directory for a relative name, else each directory up from the file's with each of `moduleDirectories`. A new `ModulePolicy.moduleBuiltin` key selects the class; native and Vitest projects keep Node's own `module`.
