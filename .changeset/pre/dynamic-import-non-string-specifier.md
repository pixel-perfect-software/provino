---
"provino": patch
"@provino/loader": patch
---

`import()` converts its specifier to a string first, as Node and Jest do, so `import(new URL(...))` and `import(pathToFileURL(...))` load the module they name instead of failing with `specifier.startsWith is not a function`, and `import()` of a Symbol rejects with a `TypeError`.
