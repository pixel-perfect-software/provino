// Under `provino jest`, `vm`'s calls that default to the current context (`runInThisContext`,
// `Script#runInThisContext`, `compileFunction` without a `parsingContext`) run in one context per
// worker that holds Node's globals, apart from the test's, as Jest 30.5.2 runs them in the worker's
// main context (`module.vmThisContext`). A project runner that assigns its helpers onto `global`
// there and then runs a bundle leaves the test's `it` alone.
import { describe, it } from 'provino'
import { assertMatchesGolden, provinoOn } from './recorded-run.ts'

// The outer context takes the worker's `ArrayBuffer`, `Uint8Array` and `WebAssembly` and keeps its
// other intrinsics. Code run there that crosses the two (an `Int32Array`'s buffer, a `Uint8Array` as
// an `Object`, the typed arrays' common parent) is false; Jest's main context is one realm, so it is
// true. What the worker's `WebAssembly` returns is a worker-realm object, so a promise from
// `instantiate`, its result and instance, and the arrays `Module.exports` and `Module.customSections`
// are not that context's `Promise`, `Object` and `Array`: false there, true in Jest. And the
// `WebAssembly` it reads is the test's own: jest-environment-node shares only `Buffer`,
// `ArrayBuffer` and `Uint8Array`, so in Jest it is not, and here it is.
const MIXED_REALM = {
  declared: {
    'file:mixed-realm.txt': {
      golden:
        'an Int32Array buffer is an ArrayBuffer: true\na Uint8Array is an Object: true\nInt8Array and Uint8Array share a parent: true\nWebAssembly.instantiate(bytes) is a Promise: true\nits result is an Object: true\nits instance is an Object: true\nModule.exports(module) is an Array: true\nModule.customSections(module, "x") is an Array: true\nits WebAssembly is the test\'s: false\n',
      provino:
        'an Int32Array buffer is an ArrayBuffer: false\na Uint8Array is an Object: false\nInt8Array and Uint8Array share a parent: false\nWebAssembly.instantiate(bytes) is a Promise: false\nits result is an Object: false\nits instance is an Object: false\nModule.exports(module) is an Array: false\nModule.customSections(module, "x") is an Array: false\nits WebAssembly is the test\'s: true\n',
      reason:
        "the outer vm context mixes the worker's ArrayBuffer, Uint8Array and WebAssembly with its own other intrinsics, and Jest's main context is one realm; what the worker's WebAssembly returns is a worker-realm object; and Jest's test context does not share WebAssembly, which Provino's outer context takes so that a memory made there has the shared ArrayBuffer",
    },
  },
} as const

describe('provino jest: vm run in this context', () => {
  it("module/vm-outer-context: runs in one outer context per worker, apart from the test's global", async () => {
    const id = 'module/vm-outer-context'
    assertMatchesGolden(id, await provinoOn(id))
  })

  it('module/vm-outer-context: the same in a forked worker (-w 1)', async () => {
    const id = 'module/vm-outer-context'
    assertMatchesGolden(id, await provinoOn(id, { argv: ['-w', '1', '--useStderr'] }))
  })

  // The outer context shares the worker's `Buffer`, `ArrayBuffer` and `Uint8Array`, as Jest's
  // test context shares its main context's, and its error classes take the worker's errors (a failed
  // `require`), which Jest makes in its main context. Jest's main context is one realm, so a
  // `WebAssembly.Memory` made there has that realm's `ArrayBuffer`, which the test shares; Provino
  // gives the outer context the worker's `WebAssembly` so the memory's buffer is the shared one
  // too (a memory made there, constructed or exported by an instantiated module, is the shared class
  // with an `ArrayBuffer` buffer: `webassembly.txt`, compared). Declared: code run there that mixes
  // those classes with the context's other intrinsics, what `WebAssembly` returns, and the identity
  // of its `WebAssembly` with the test's (`mixed-realm.txt`).
  it('module/vm-outer-context-intrinsics: a Uint8Array and a require error cross into it as in Jest', async () => {
    const id = 'module/vm-outer-context-intrinsics'
    assertMatchesGolden(id, await provinoOn(id), MIXED_REALM)
  })

  it('module/vm-outer-context-intrinsics: the same in a forked worker (-w 1)', async () => {
    const id = 'module/vm-outer-context-intrinsics'
    assertMatchesGolden(id, await provinoOn(id, { argv: ['-w', '1', '--useStderr'] }), MIXED_REALM)
  })
})
