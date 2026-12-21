---
"provino": patch
"@provino/loader": patch
---

A stack read while code has set `Error.prepareStackTrace` to `undefined` or `null` for a moment (as a UI library's development build does around its component-stack read) is still source-mapped, so a dev warning's component frame and such a stack point at the line and column in the file as written, as under Jest. A formatter of the code's own still gets V8's structured call sites. One difference from Jest stays: after setting it to `undefined`, reading `Error.prepareStackTrace` back gives Provino's formatter, not `undefined`.
