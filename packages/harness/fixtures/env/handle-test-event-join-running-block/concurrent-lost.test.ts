declare const __log: (line: string) => void
declare const __block: () => unknown
declare const __into: (block: unknown, register: () => void) => void

// A test registers a concurrent test into a running block whose concurrent group has run.
describe('group', () => {
  const group = __block()
  it.concurrent('first concurrent', async () => __log('test group > first concurrent'))
  it('registers a concurrent test', () => {
    __log('test group > registers a concurrent test')
    __into(group, () => {
      it.concurrent('joined concurrent', async () => __log('test group > joined concurrent'))
    })
  })
})
