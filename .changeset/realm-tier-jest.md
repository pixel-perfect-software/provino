---
"provino": patch
"@provino/dialect-jest": patch
"@provino/dialect-vitest": patch
"@provino/loader": patch
"@provino/policy": patch
"@provino/types": patch
---

`provino jest` runs each test file in a vm context of its own, as jest-environment-node does, so a test's `require('vm')` is Node's own and code a project runs through `vm.runInThisContext` reaches the worker's main context. There is no opt-out: no Jest config key or flag selects another tier, and a project on jest-light-runner still runs at isolation `none`. Native and Vitest projects run as before. The `vmThisContext` key is removed from the `provino/node` module policy, since nothing builds an outer context any more. A custom Jest environment with no `getVmContext` fails only its own file, with Jest's text.
