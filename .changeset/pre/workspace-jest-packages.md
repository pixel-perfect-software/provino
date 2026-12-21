---
"@provino/dialect-jest": patch
"provino": patch
---

`provino jest` recognises Jest's own packages (`jest-runner`, `jest-circus`, `jest-environment-node`, `babel-jest`) when they are workspace packages whose real path has no `node_modules` in it. A path outside `node_modules` is matched by the `name` in its nearest `package.json`; a package with another name there is still refused.
