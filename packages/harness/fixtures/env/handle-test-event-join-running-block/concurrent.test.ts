declare const __log: (line: string) => void
declare const __block: () => unknown
declare const __into: (block: unknown, register: () => void) => void

// A concurrent test registers a plain test into its running block; a test registers a concurrent
// test into a running block that has no concurrent group.
describe('group', () => {
  const group = __block()
  it.concurrent('first concurrent', async () => {
    __log('test group > first concurrent')
    __into(group, () => {
      it('joined plain', () => __log('test group > joined plain'))
    })
  })
  it.concurrent('second concurrent', async () => __log('test group > second concurrent'))
  it('sequential', () => __log('test group > sequential'))
})

describe('plain', () => {
  const plain = __block()
  beforeEach(() => __log('beforeEach plain'))
  it('registers a concurrent test', () => {
    __log('test plain > registers a concurrent test')
    __into(plain, () => {
      it.concurrent('joined concurrent', async () => __log('test plain > joined concurrent'))
    })
  })
  it('declared after', () => __log('test plain > declared after'))
})
