---
"provino": patch
"@provino/dialect-jest": patch
---

A Jest Node environment class that holds a DOM window as a property of its global (`this.global.window = new JSDOM().window`) is no longer run as a window under `provino jest`: `window` stays that window, `document.defaultView` is the window, and the test's global keeps Node's `setImmediate` and `fetch` and gets none of the window's names, as in Jest. A test on the project's Node environment now finds jest-environment-node's `globalsCleanup` mode under `Symbol.for('$$jest-deletion-mode')` on its global.
