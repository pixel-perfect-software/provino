---
'provino': patch
'@provino/dialect-jest': patch
'@provino/env-shared': patch
---

A Jest project's jsdom file sees `window`, `self`, `top` and `parent` as getters on the global, so `jest.spyOn(globalThis, 'window', 'get')` works (it failed with "Property `window` does not have access type get"). This matches older jest-environment-jsdom (jsdom 20, all four configurable). It is more permissive than Jest 30.5's jsdom for `window` and `top`, which are not configurable there: the getters stay configurable so each file's global is restored. `self` and `parent` get a setter that replaces the property where the window has one, as jsdom's do.
