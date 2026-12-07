declare const __log: (line: string) => void
declare const __block: () => unknown
declare const __into: (block: unknown, register: () => void) => void

// Under jest.retryTimes, a test that failed waits for its retry until the block's tests are done;
// a joined `.only` test registered meanwhile focuses the file, and the retry meets that focus.
jest.retryTimes(1)
let attempts = 0
describe('retried', () => {
  const retried = __block()
  it('fails once', () => {
    attempts += 1
    __log(`test retried > fails once (attempt ${attempts})`)
    if (attempts === 1) throw new Error('fails once')
  })
  it('registers a focused test', () => {
    __log('test retried > registers a focused test')
    __into(retried, () => {
      it.only('joined only', () => __log('test retried > joined only'))
    })
  })
})
