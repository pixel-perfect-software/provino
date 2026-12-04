---
'provino': patch
'@provino/dialect-jest': patch
'@provino/env-shared': patch
---

A Jest project's jsdom file sees `window`, `self`, `top` and `parent` as getters on the global, as in the window Jest runs the test in, so `jest.spyOn(globalThis, 'window', 'get')` works (it failed with "Property `window` does not have access type get"). The getters stay configurable so each file's global is restored.
