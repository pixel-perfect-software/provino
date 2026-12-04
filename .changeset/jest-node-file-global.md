---
"provino": patch
"@provino/dialect-jest": patch
---

`provino jest` on a window environment that hands the window Node's `Blob` and `FormData` (an environment that respects Node's globals) now gives `FormData` entries Node's `File`, as Jest does: a `Blob` appended to a `FormData` reads back as an instance of the test's `Blob`. Node's own code reads the real global `File`, which Jest never replaces with the window's; here the window's `File` replaced it, so the entry was a jsdom `File` that is no instance of Node's `Blob`.
