---
'provino': patch
'@provino/dialect-jest': patch
---

Under `provino jest`, `require('./x.js')` loads `x.js` even where an `x.ts` sits beside it, and `.cjs` never finds a `.cts`, as Jest's resolver has no extension alias. The native runner keeps its `.js` to `.ts` lookup.
