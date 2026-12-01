---
"provino": patch
"@provino/types": patch
---

A worker reads each test file once: the docblock read and the module load share the same text, so one `open` and read per file is saved on every suite. `FileRegistryOptions` gains the optional `entrySource`.
