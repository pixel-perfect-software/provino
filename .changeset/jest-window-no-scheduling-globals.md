---
"provino": patch
"@provino/dialect-jest": patch
---

`provino jest` hides Node's `setImmediate`, `clearImmediate` and `MessageChannel` from a jsdom file, as Jest's window has none of them. A package that picks its scheduler as it loads (React's scheduler) now falls back to `setTimeout` as it does under Jest, which fixes `waitFor` and effect orderings that depended on the other choice. jsdom's own code (FileReader, XMLHttpRequest) still finds them.
