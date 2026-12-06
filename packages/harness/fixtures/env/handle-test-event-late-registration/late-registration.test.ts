declare const __log: (line: string) => void

type Fn = () => unknown
type Entry = { name?: string; type?: string; asyncError: { stack?: string } }
type Block = {
  name: string
  tests: Entry[]
  hooks: Entry[]
  children: Array<{ type: string; name: string }>
}
type State = { currentDescribeBlock: Block; currentlyRunningTest: unknown; hasStarted: boolean }

// A helper that declares an empty-but-for-one-test describe while the file is collected, keeps
// its block from the runner's state, and later adds tests and hooks to that block from inside a
// running test: it points the state at the block, clears the running test and the started flag,
// registers, puts the state back, and swaps the new entry's `asyncError` for a plain object.
function lateHelpers(name: string) {
  const state = (globalThis as unknown as { CIRCUS_STATE: State }).CIRCUS_STATE
  let block: Block | undefined
  describe(name, () => {
    it('placeholder', () => __log(`test ${name} > placeholder`))
    afterAll(() => __log(`afterAll ${name}`))
    block = state.currentDescribeBlock
  })
  const inBlock = (register: () => void, list: 'tests' | 'hooks'): void => {
    const saved = [
      state.currentDescribeBlock,
      state.currentlyRunningTest,
      state.hasStarted,
    ] as const
    state.currentDescribeBlock = block as Block
    state.currentlyRunningTest = null
    state.hasStarted = false
    try {
      register()
      const entries = (block as Block)[list]
      const last = entries[entries.length - 1] as Entry
      __log(`registered ${list === 'tests' ? `test ${last.name}` : `hook ${last.type}`}`)
      last.asyncError = { stack: last.asyncError.stack }
    } finally {
      ;[state.currentDescribeBlock, state.currentlyRunningTest, state.hasStarted] = saved
    }
  }
  return {
    it: (title: string, fn: Fn) => inBlock(() => it(title, fn), 'tests'),
    beforeEach: (fn: Fn) => inBlock(() => beforeEach(fn), 'hooks'),
    afterEach: (fn: Fn) => inBlock(() => afterEach(fn), 'hooks'),
    block: () => block as Block,
  }
}

describe('compiles', () => {
  it('registers the tests', () => {
    __log('test compiles > registers the tests')
    late.beforeEach(() => __log('beforeEach added'))
    late.afterEach(() => __log('afterEach added'))
    late.it('added one', () => __log('test added one'))
    late.it('added two', () => {
      __log('test added two')
      throw new Error('added two fails')
    })
    late.it('added three', () => __log('test added three'))
    const block = late.block()
    __log(`block tests: ${block.tests.map((entry) => entry.name).join(', ')}`)
    __log(`block hooks: ${block.hooks.map((entry) => entry.type).join(', ')}`)
    __log(
      `block children: ${block.children.map((child) => `${child.type}:${child.name}`).join(', ')}`,
    )
  })
  const late = lateHelpers('exported')
  it('after the block', () => __log('test compiles > after the block'))
})

describe('later', () => {
  it('runs last', () => __log('test later > runs last'))
})
