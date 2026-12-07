declare const __log: (line: string) => void
declare const __block: () => unknown
declare const __into: (block: unknown, register: () => void) => void

// Each-hooks registered while a test or a hook runs: a test takes its block's each-hooks as it
// starts, so an `afterEach` the running test adds (beside one the block declares) and a
// `beforeEach` a running `beforeEach` adds wait for the tests after it.
let registered = false
describe('block', () => {
  const block = __block()
  afterEach(() => __log('afterEach declared'))
  beforeEach(() => {
    __log('beforeEach declared')
    if (!registered) {
      registered = true
      __into(block, () => {
        beforeEach(() => __log('beforeEach added by a beforeEach'))
      })
    }
  })
  it('registers', () => {
    __log('test block > registers')
    __into(block, () => {
      afterEach(() => __log('afterEach added'))
      it('joined', () => __log('test block > joined'))
    })
  })
  it('later', () => __log('test block > later'))
})
