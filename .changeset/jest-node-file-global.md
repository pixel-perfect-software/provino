---
"provino": patch
"@provino/dialect-jest": patch
"@provino/env-shared": patch
---

`provino jest` on a window environment that hands the window Node's `Blob` and `FormData` (an environment that respects Node's globals) now gives Node's own code Node's `File`, as Jest does: a `Blob` appended to a `FormData` reads back as an instance of the test's `Blob`, and `Response.formData()` on a multipart body with a file part no longer throws. The test still sees the window's `File`. `populateGlobal` has a new option, `nodeInternalKeys`, for keys whose reads by Node's own code keep the global's earlier value.
