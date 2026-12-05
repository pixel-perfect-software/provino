---
"provino": patch
"@provino/dialect-jest": patch
"@provino/dialect-vitest": patch
---

A CommonJS module's `module.require` is now its own `require`, as Jest's is: `provino jest` loads it through the registry, so mocks and builtins work through it, and `(module && module['require']).call(module, 'timers')` gives Node's timers. A UI library's `act()` queue reads `setImmediate` this way and fell back to `new MessageChannel()`, which a jsdom file doesn't have, so its tests failed with `MessageChannel is not a constructor`. A native project gets the same; the Vitest dialect keeps Vitest's module object, which has no `require`.
