declare const __log: (line: string) => void
declare const __block: () => unknown
declare const __into: (block: unknown, register: () => void) => void

// Run with `-t keep`: a test the pattern keeps registers two tests into its running block, and
// the pattern decides each one's run as it reaches it.
describe('filtered', () => {
  const filtered = __block()
  it('keep registers', () => {
    __log('test filtered > keep registers')
    __into(filtered, () => {
      it('keep joined', () => __log('test filtered > keep joined'))
      it('drop joined', () => __log('test filtered > drop joined'))
    })
  })
  it('drop declared', () => __log('test filtered > drop declared'))
})
