declare const __log: (line: string) => void
declare const __block: () => unknown
declare const __into: (block: unknown, register: () => void) => void

// A test registers tests and hooks into the block that is running it, and into an ancestor block
// that is running: they join the live block and run after the block's remaining children, with
// the block's hooks; the each-hooks added reach the block's later tests too.
describe('outer', () => {
  const outer = __block()
  describe('own', () => {
    const own = __block()
    it('registers into its own block', () => {
      __log('test own > registers into its own block')
      __into(own, () => {
        beforeEach(() => __log('beforeEach added to own'))
        afterEach(() => __log('afterEach added to own'))
        beforeAll(() => __log('beforeAll added to own'))
        afterAll(() => __log('afterAll added to own'))
        it('joined', () => {
          __log('test own > joined')
          __into(own, () => {
            it('joined by a joined test', () => __log('test own > joined by a joined test'))
          })
        })
        it.skip('joined skipped', () => __log('test own > joined skipped'))
        it.todo('joined todo')
        it('joined failing', () => {
          __log('test own > joined failing')
          throw new Error('joined failing fails')
        })
      })
    })
    it('declared after', () => __log('test own > declared after'))
    afterAll(() => __log('afterAll own'))
  })
  describe('inner', () => {
    it('registers into the ancestor', () => {
      __log('test inner > registers into the ancestor')
      __into(outer, () => {
        afterEach(() => __log('afterEach added to outer'))
        it('joined outer', () => __log('test outer > joined outer'))
      })
    })
    it('inner after', () => __log('test inner > inner after'))
  })
  it('outer after', () => __log('test outer > outer after'))
  afterAll(() => __log('afterAll outer'))
})

describe('later', () => {
  it('runs last', () => __log('test later > runs last'))
})
