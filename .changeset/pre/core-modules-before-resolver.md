---
"provino": patch
---

`provino jest`: a core module (`fs`, `node:fs`, a `node:`-only builtin such as `node:test`) is answered before the project's custom `resolver` is asked, as Jest does, so a resolver that only knows workspace packages no longer fails every file with `Cannot find module 'node:fs'`. A `moduleNameMapper` rule that matches the name still sends it through the resolver.
