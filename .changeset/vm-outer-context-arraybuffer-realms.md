---
"provino": patch
"@provino/loader": patch
---

Under `provino jest`, code a test runs through `vm.runInThisContext` keeps its own `WebAssembly` again, so an exported WebAssembly function is a `Function` there and `WebAssembly.instantiate(bytes)` returns that context's `Promise`, as in Jest. Its `ArrayBuffer` still accepts the test's buffers and now also the array buffers of that context's own typed arrays and WebAssembly memories. `vm.runInThisContext('ArrayBuffer') === ArrayBuffer` is now false in a test (Jest: true).
