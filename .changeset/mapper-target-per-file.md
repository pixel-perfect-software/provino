---
'provino': patch
'@provino/dialect-jest': patch
---

Under `provino jest`, the package a `moduleNameMapper` rule maps to (a React mapped to another installed copy, say) is now evaluated again in every test file, as in Jest, along with its own files and a dependency only it uses. Before, it was loaded once per worker while the packages that require it were fresh in each file, so state a library kept on it (a context cached on React) leaked into the next file and could trigger warnings such as React's "multiple renderers" in a later file.
