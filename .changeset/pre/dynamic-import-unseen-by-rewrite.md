---
"provino": patch
"@provino/loader": patch
"@provino/transform": patch
"@provino/types": patch
---

`import()` that the loader's source rewrite can't see now loads its module. An `import()` with a computed specifier (`import(url)`, a template with a substitution) counts as a dynamic import, so a CommonJS file takes the rewrite and a file whose only module syntax is such a call runs in module form. Under `--experimental-vm-modules`, a module whose code names `import` and `eval` or `Function` is compiled with an import callback, so an `import()` inside `eval` or `new Function` loads through the module registry of the test file whose code made the call (a call a file leaves behind uses that file's registry, never a later file's), where it failed with `ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING`. The module it returns holds the exports' values as of each `import()`, not live bindings. `TransformRecord` gains `hasDynamicImport`, and the transform cache's entry format moves to version 3 (older entries read as misses).
