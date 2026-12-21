---
'@provino/dialect-jest': patch
'provino': patch
---

`provino jest` loads `jest-mock` from the project, as Jest does. It no longer serves a stand-in for it, so a project's own `jest-mock` package (or a workspace package of that name) is what a require or import gets, and `new ModuleMocker(…)` works. `@jest/globals`, `expect` and `@jest/expect` are still served.
