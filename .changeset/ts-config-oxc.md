---
'provino': minor
'@provino/config': minor
---

A `provino.config.ts` (or `.mts`, `.cts`) that Node's type stripping can't take, such as one with an `enum`, a namespace with values or a parameter property, now loads through Provino's own Oxc transform, as do the local `.ts` files it imports. On Node 22.15 to 22.17, which don't strip types, every TypeScript config takes that path. A config Node strips loads as before, without loading Oxc.
