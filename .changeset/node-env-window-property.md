---
"provino": patch
"@provino/dialect-jest": patch
---

A Jest environment class whose global is not its own window (a Node or edge class) is run as that global under `provino jest`, as in Jest: the test sees the names the class's global holds, its own values of names a DOM window also has (`navigator`, `Event`) included, and none of the window names it lacks. A class that holds a DOM window as a property (`this.global.window = new JSDOM().window`) is no longer run as a window: `window` stays that window, `document.defaultView` is the window, and the test's global keeps Node's `setImmediate` and `fetch`. A test on the project's Node environment now finds jest-environment-node's `globalsCleanup` mode under `Symbol.for('$jest-deletion-mode')` on its global; a file that picks another environment with a docblock does not.
