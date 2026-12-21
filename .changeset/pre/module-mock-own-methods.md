---
"@provino/mock": patch
"provino": patch
---

A mock that is a module's whole value (an automocked module whose value is a function, or a `jest.mock` factory that returns `jest.fn()`) has its methods as own properties, as Jest's do, so `import * as ns` compiled by Babel keeps `ns.mockReturnValue` and the rest.
