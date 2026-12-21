---
'provino': patch
---

A dual package whose `exports` list `module-sync` before `node` and `require` is now one copy in a test file under `provino jest`, as in Jest: a package Provino loads natively that requires it no longer gets the ES module build beside the CommonJS build the test file gets, so `instanceof` and similar checks across the two agree from the first run, not only once the results cache knows the package.
