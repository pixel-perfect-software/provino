// Under `provino jest`, `vm`'s calls that default to the current context (`runInThisContext`,
// `Script#runInThisContext`, `compileFunction` without a `parsingContext`) run in one context per
// worker that holds Node's globals, apart from the test's, as Jest 30.5.2 runs them in the worker's
// main context (`module.vmThisContext`). A project runner that assigns its helpers onto `global`
// there and then runs a bundle leaves the test's `it` alone.
import { describe, it } from 'provino'
import { assertMatchesGolden, provinoOn } from './recorded-run.ts'

// The outer context takes the worker's `ArrayBuffer` (wrapped so `instanceof` also accepts the
// context's own array buffers) and `Uint8Array`, and keeps its other intrinsics, `WebAssembly`
// included. What it returns, and a buffer of the context's own typed arrays, are what Jest's one
// main realm gives (`webassembly.txt`, compared). Declared: a `Uint8Array` is not an `Object`
// there, the typed arrays' common parent is two, and the `ArrayBuffer` it reads is a wrapper of the
// test's, not the test's own.
const MIXED_REALM = {
  declared: {
    'file:mixed-realm.txt': {
      golden:
        "a Uint8Array is an Object: true\nInt8Array and Uint8Array share a parent: true\nits ArrayBuffer is the test's: true\n",
      provino:
        "a Uint8Array is an Object: false\nInt8Array and Uint8Array share a parent: false\nits ArrayBuffer is the test's: false\n",
      reason:
        "the outer vm context mixes the worker's Uint8Array with its own other intrinsics, and Jest's main context is one realm; its ArrayBuffer is a wrapper of the worker's that also accepts the context's own, so it is not the test's own",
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
  // `require`), which Jest makes in its main context. Its `WebAssembly` is its own, as Jest's main
  // context's, and its `ArrayBuffer` also accepts the context's own array buffers, so a memory's
  // buffer, an `Int32Array`'s and a new one are array buffers, and an exported function is a
  // `Function` there (`webassembly.txt`, compared). Declared: `mixed-realm.txt`.
  it('module/vm-outer-context-intrinsics: a Uint8Array and a require error cross into it as in Jest', async () => {
    const id = 'module/vm-outer-context-intrinsics'
    assertMatchesGolden(id, await provinoOn(id), MIXED_REALM)
  })

  it('module/vm-outer-context-intrinsics: the same in a forked worker (-w 1)', async () => {
    const id = 'module/vm-outer-context-intrinsics'
    assertMatchesGolden(id, await provinoOn(id, { argv: ['-w', '1', '--useStderr'] }), MIXED_REALM)
  })
})
