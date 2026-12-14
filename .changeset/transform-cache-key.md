---
"provino": patch
"@provino/transform": patch
"@provino/loader": patch
"@provino/types": patch
---

For ts-jest (29.4), babel-jest (29.7 and 30.5), @swc/jest (0.2.39 and later 0.2 releases) and esbuild-jest (0.5.0), Provino now makes a file's transform cache key itself, from the inputs the transformer's output depends on, so a warm run never loads the project's transformer: ts-jest's TypeScript compiler is not built, and babel-jest, @swc/jest and esbuild-jest are not required. The key covers the file, the transformer's options and the Jest config, the versions of the transformer and of what it drives, the environment variables it reads, its config files (the tsconfig and its `extends` chain, Babel's root and relative configs and browserslist's, `.swcrc`, a JavaScript config read for its local requires, relative paths and `process.env` names), and, for ts-jest without `isolatedModules`, the import closure of the file, so an edit to a type-only file two imports away still misses. An input Provino can't decide (a config that reads `process.env` by a computed name, a missing file, a release line it hasn't read) makes it load the transformer and call its own `getCacheKey`, as before; any other transformer is loaded and called as before. The transformer is loaded at the first file that misses. Entries made by earlier releases are not read again and age out of the cache. Watch mode drops what the key read when a file changes (`ModuleTransformer.forget`).
