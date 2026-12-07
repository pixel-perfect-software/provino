declare const __log: (line: string) => void
declare const __block: () => unknown
declare const __into: (block: unknown, register: () => void) => void

// Run with `--randomize --seed 7`: the block's children are shuffled when it starts, and a test
// one of them registers into the block joins the shuffled list and is reported with it.
describe('shuffled', () => {
  const shuffled = __block()
  it('first', () => __log('test shuffled > first'))
  it('registers', () => {
    __log('test shuffled > registers')
    __into(shuffled, () => {
      it('joined', () => __log('test shuffled > joined'))
    })
  })
  it('third', () => __log('test shuffled > third'))
  it('fourth', () => __log('test shuffled > fourth'))
})
