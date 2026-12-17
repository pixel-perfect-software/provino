---
"@provino/transform": patch
"provino": patch
---

Send a file back to ts-jest when Provino's own compile would change what it does in two more cases: code that runs above an import (ts-jest emits CommonJS, so a statement above a `require` runs before that module loads, such as a setup file that sets a global and then imports a library that reads it; the `jest.mock` calls ts-jest hoists, imports first and declarations that run nothing don't count), and a function written inside a `.each` table (the title and any snapshot keyed by it show the function's source, which differs between compilers). Only that file goes back; the rest of the project stays on Provino.
