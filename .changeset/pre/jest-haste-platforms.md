---
"provino": patch
"@provino/dialect-jest": patch
"@provino/types": patch
"@provino/resolver": patch
"@provino/loader": patch
"@provino/config": patch
"@provino/orchestrator": patch
---

`provino jest` follows a project's `haste.defaultPlatform` and `haste.platforms` as Jest does: a specifier without an extension tries every module file extension with the default platform (`Button.ios.ts`), then with `native` when `platforms` lists it, then the plain file. A React Native preset's shim that re-exports its platform file (`Platform.js` requiring `./Platform`) now reaches `Platform.ios.js` instead of itself, and a package under `node_modules` that the transform takes follows the same order. A project without platforms resolves as before.
