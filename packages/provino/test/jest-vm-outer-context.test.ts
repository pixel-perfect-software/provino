// Under `provino jest`, `vm`'s calls that default to the current context (`runInThisContext`,
// `Script#runInThisContext`, `compileFunction` without a `parsingContext`) run in one context per
// worker that holds Node's globals, apart from the test's, as Jest 30.5.2 runs them in the worker's
// main context (`module.vmThisContext`). A project runner that assigns its helpers onto `global`
// there and then runs a bundle leaves the test's `it` alone.
import { describe, it } from 'provino'
import { assertMatchesGolden, provinoOn } from './recorded-run.ts'

// The outer context takes the worker's `ArrayBuffer`, `Uint8Array` and `WebAssembly` and keeps its other intrinsics,
// so a check that crosses the two (an `Int32Array`'s buffer, a `Uint8Array` as an `Object`, the
// typed arrays' common parent) is false there; Jest's main context is one realm, so it is true.
const MIXED_REALM = {
  declared: {
    'file:mixed-realm.txt': {
      golden:
        'an Int32Array buffer is an ArrayBuffer: true\na Uint8Array is an Object: true\nInt8Array and Uint8Array share a parent: true\n',
      provino:
        'an Int32Array buffer is an ArrayBuffer: false\na Uint8Array is an Object: false\nInt8Array and Uint8Array share a parent: false\n',
      reason:
        "the outer vm context mixes the worker's ArrayBuffer, Uint8Array and WebAssembly with its own other intrinsics; Jest's main context is one realm",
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

  // The outer context shares the worker's `Buffer`, `ArrayBuffer`, `Uint8Array` and `WebAssembly` (a memory made there, constructed or exported by an instantiated module, is the shared class with an `ArrayBuffer` buffer: `webassembly.txt`, compared), as Jest's test
  // context shares its main context's, and its error classes take the worker's errors (a failed
  // `require`), which Jest makes in its main context. Declared: code run there that mixes those
  // classes with the context's other intrinsics (`mixed-realm.txt`) sees two realms, where Jest's
  // main context is one.
  it('module/vm-outer-context-intrinsics: a Uint8Array and a require error cross into it as in Jest', async () => {
    const id = 'module/vm-outer-context-intrinsics'
    assertMatchesGolden(id, await provinoOn(id), MIXED_REALM)
  })

  it('module/vm-outer-context-intrinsics: the same in a forked worker (-w 1)', async () => {
    const id = 'module/vm-outer-context-intrinsics'
    assertMatchesGolden(id, await provinoOn(id, { argv: ['-w', '1', '--useStderr'] }), MIXED_REALM)
  })
})
