// Under `provino jest`, `vm`'s calls that default to the current context (`runInThisContext`,
// `Script#runInThisContext`, `compileFunction` without a `parsingContext`) run in the worker's main
// context, apart from each test file's own context, as Jest 30.5.2 runs them. A project runner that
// assigns its helpers onto `global` there and then runs a bundle leaves the test's `it` alone.
import { describe, it } from 'provino'
import { assertMatchesGolden, provinoOn } from './recorded-run.ts'

describe('provino jest: vm run in this context', () => {
  it("module/vm-outer-context: vm.runInThisContext reaches the worker's main context, apart from the test's", async () => {
    const id = 'module/vm-outer-context'
    assertMatchesGolden(id, await provinoOn(id))
  })

  it("module/vm-outer-context: vm.runInThisContext reaches the worker's main context in a forked worker too (-w 1)", async () => {
    const id = 'module/vm-outer-context'
    assertMatchesGolden(id, await provinoOn(id, { argv: ['-w', '1', '--useStderr'] }))
  })

  // At the realm tier (D283) Node's own `vm` runs in the worker's main context, one realm, as Jest's
  // does: a `Uint8Array` and a failed `require` cross into it, code there that mixes its typed
  // arrays or reads what `WebAssembly` returns sees one realm, and its `WebAssembly` is not the
  // test's (jest-environment-node shares only `Buffer`, `ArrayBuffer` and `Uint8Array`).
  it('module/vm-outer-context-intrinsics: a Uint8Array and a require error cross into it as in Jest', async () => {
    const id = 'module/vm-outer-context-intrinsics'
    assertMatchesGolden(id, await provinoOn(id))
  })

  it('module/vm-outer-context-intrinsics: the same in a forked worker (-w 1)', async () => {
    const id = 'module/vm-outer-context-intrinsics'
    assertMatchesGolden(id, await provinoOn(id, { argv: ['-w', '1', '--useStderr'] }))
  })
})
