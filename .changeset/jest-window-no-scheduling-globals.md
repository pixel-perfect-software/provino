---
"provino": patch
"@provino/dialect-jest": patch
---

`provino jest` hides Node's `setImmediate`, `clearImmediate` and `MessageChannel` from a jsdom file, as Jest's window has none of them, also in a callback jsdom calls (an event listener, a FileReader's `onload`, a `requestAnimationFrame` callback). A package that picks its scheduler as it loads (React's scheduler) now falls back to `setTimeout` as it does under Jest, which fixes `waitFor` and effect orderings that depended on the other choice. A `setImmediate` the test assigns is the test's, and jsdom's own code (its XMLHttpRequest) keeps Node's, wherever jsdom is installed. Provino's own code no longer reads them from the global, so the V8 code cache keeps writing under a window file.
