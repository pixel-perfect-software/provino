---
"provino": patch
"@provino/dialect-jest": patch
"@provino/dialect-vitest": patch
---

`ModulePolicy.moduleRequire` makes a CommonJS module's `module.require` its own `require` ('own' for Jest and native projects, 'none' for Vitest), so a package that reads Node's timers through `module.require` no longer falls back to `MessageChannel` under `provino jest`.
