declare const __log: (line: string) => void
declare const __block: () => unknown
declare const __into: (block: unknown, register: () => void) => void

// A test registers an `.only` test into its running block.
describe('focused', () => {
  const focused = __block()
  it('registers a focused test', () => {
    __log('test focused > registers a focused test')
    __into(focused, () => {
      it.only('joined only', () => __log('test focused > joined only'))
      it('joined plain', () => __log('test focused > joined plain'))
    })
  })
  it('declared after', () => __log('test focused > declared after'))
})

describe('elsewhere', () => {
  it('runs later', () => __log('test elsewhere > runs later'))
})
