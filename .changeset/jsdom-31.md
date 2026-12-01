---
"provino": patch
"@provino/env-jsdom": patch
"@provino/env-shared": patch
"@provino/dialect-jest": patch
---

Native and Vitest-dialect projects accept jsdom 26 to 31 (the `jsdom` peer range is now `>=26 <32`). jsdom 31 needs Node 22.22.2, 24.15 or later, which is jsdom's own requirement. Under jsdom 31, `new DOMRect(0, 0, 1, 1).toJSON()` and `performance.toJSON()` are built in the window's realm, so they were no `Object` in a test and failed `toStrictEqual` against a literal; the environment now copies a `toJSON()` result into an `Object` of the test's realm, as in Jest. A Vitest-dialect project is unchanged.
