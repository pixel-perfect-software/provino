---
"@provino/loader": patch
---

A `realm` file registry now runs the file's modules in the file's own vm context (`FileRegistryOptions.context`) instead of throwing `LOADER_NOT_IMPLEMENTED`. Every `node_modules` package the file loads is evaluated in that context, once per file; a JSON module is parsed with the context's `JSON`; the builtin `vm` is Node's own. Builtins and `.node` addons stay shared by the worker. No dialect selects the tier yet.
