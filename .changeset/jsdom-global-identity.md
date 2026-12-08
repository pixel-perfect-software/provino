---
"provino": patch
"@provino/env-shared": patch
"@provino/dialect-jest": patch
---

Under `provino jest`, a jsdom file's global reads as the window: `globalThis.constructor.name` is `Window`, `Object.prototype.toString.call(globalThis)` is `[object Window]`, and pretty-format prints the window as `[Window]`, as in Jest. `globalThis instanceof Window` is still false.
