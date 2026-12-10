---
"provino": patch
"@provino/loader": patch
---

Under `provino jest`, code a test runs with `vm.runInThisContext` (or `vm.Script#runInThisContext`, or `vm.compileFunction` without a `parsingContext`) now meets the test's own `WebAssembly`, as Jest's test context shares its main context's. A `WebAssembly.Memory` made there, by the constructor or exported by a module it instantiates, passes `instanceof WebAssembly.Memory`, and its `buffer` passes `instanceof ArrayBuffer`, in the test and there. The other intrinsics stay the context's own, so code there that mixes them with the shared classes (an `Int32Array`'s buffer as an `ArrayBuffer`, a `Uint8Array` as an `Object`) still sees two realms where Jest's main context is one: a declared difference. Native and Vitest projects keep Node's `vm`.
