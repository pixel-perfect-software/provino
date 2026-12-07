---
"provino": patch
"@provino/loader": patch
---

Under `provino jest`, code a test runs with `vm.runInThisContext` (or `vm.Script#runInThisContext`, or `vm.compileFunction` without a `parsingContext`) now meets the test's own `Buffer`, `ArrayBuffer` and `Uint8Array`, as Jest's test context shares its main context's: a `Uint8Array` the test made passes `instanceof Uint8Array` there, and one made there passes it in the test. The context's own error classes also take the worker's errors, so a failed `require` caught by such code is an `Error` there, as Jest's runner-made error is in its main context; an error the context's own code throws is still its own class's, and an `Error` made there is still not the test's `Error`. The other typed arrays and intrinsics stay the context's own. Native and Vitest projects keep Node's `vm`.
