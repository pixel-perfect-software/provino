// Under `provino jest`, `vm`'s calls that default to the current context (`runInThisContext`,
// `Script#runInThisContext`, `compileFunction` without a `parsingContext`) run in one context per
// worker that holds Node's globals, apart from the test's, as Jest 30.5.2 runs them in the worker's
// main context (`module.vmThisContext`). A project runner that assigns its helpers onto `global`
// there and then runs a bundle leaves the test's `it` alone.
import { describe, it } from 'provino'
import { assertMatchesGolden, provinoOn } from './recorded-run.ts'

describe('provino jest: vm run in this context', () => {
  it("module/vm-outer-context: runs in one outer context per worker, apart from the test's global", async () => {
    const id = 'module/vm-outer-context'
    assertMatchesGolden(id, await provinoOn(id))
  })

  it('module/vm-outer-context: the same in a forked worker (-w 1)', async () => {
    const id = 'module/vm-outer-context'
    assertMatchesGolden(id, await provinoOn(id, { argv: ['-w', '1', '--useStderr'] }))
  })

  // The outer context shares the worker's `Buffer`, `ArrayBuffer` and `Uint8Array`, as Jest's test
  // context shares its main context's, and its error classes take the worker's errors (a failed
  // `require`), which Jest makes in its main context.
  it('module/vm-outer-context-intrinsics: a Uint8Array and a require error cross into it as in Jest', async () => {
    const id = 'module/vm-outer-context-intrinsics'
    assertMatchesGolden(id, await provinoOn(id))
  })

  it('module/vm-outer-context-intrinsics: the same in a forked worker (-w 1)', async () => {
    const id = 'module/vm-outer-context-intrinsics'
    assertMatchesGolden(id, await provinoOn(id, { argv: ['-w', '1', '--useStderr'] }))
  })
})
