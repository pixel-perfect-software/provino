declare const __log: (line: string) => void
declare const __block: () => unknown
declare const __into: (block: unknown, register: () => void) => void

// A test registers a test into a block that has finished running.
let first: unknown
describe('first', () => {
  first = __block()
  it('ran', () => __log('test first > ran'))
})

describe('second', () => {
  it('registers into the finished block', () => {
    __log('test second > registers into the finished block')
    __into(first, () => {
      it('joined late', () => __log('test first > joined late'))
    })
  })
  it('after', () => __log('test second > after'))
})
