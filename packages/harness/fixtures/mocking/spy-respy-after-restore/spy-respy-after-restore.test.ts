// A second spyOn on the same method after restoreAllMocks, restored the three ways a project does it.
const M = jest
const c = (id: string, run: () => unknown) => {
  test(id, () => observe(id, run))
}

const target = {
  warn(..._args: unknown[]): string {
    return 'original'
  },
}

describe('afterEach restores with an arrow', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })
  c('first spy records a call', () => {
    const spy = M.spyOn(target, 'warn').mockImplementation(() => 'a')
    target.warn('one')
    return { calls: spy.mock.calls.length, installed: target.warn === spy }
  })
  c('second spy after the arrow restore has no calls', () => {
    const spy = M.spyOn(target, 'warn').mockImplementation(() => 'b')
    const fresh = spy.mock.calls.length
    target.warn('two')
    return { fresh, calls: spy.mock.calls.length }
  })
})

describe('afterEach passes restoreAllMocks detached', () => {
  afterEach(jest.restoreAllMocks)
  c('first spy under the detached restore records a call', () => {
    const spy = M.spyOn(target, 'warn').mockImplementation(() => 'a')
    target.warn('one')
    return { calls: spy.mock.calls.length }
  })
  c('second spy after the detached restore has no calls', () => {
    const spy = M.spyOn(target, 'warn').mockImplementation(() => 'b')
    const fresh = spy.mock.calls.length
    target.warn('two')
    return { fresh, calls: spy.mock.calls.length, restoredBefore: typeof target.warn }
  })
})

describe('by hand', () => {
  c('a respy after restoreAllMocks is a new mock without the old calls', () => {
    const first = M.spyOn(target, 'warn').mockImplementation(() => 'a')
    target.warn('one')
    M.restoreAllMocks()
    const originalBack = target.warn !== first && target.warn('x') === 'original'
    const second = M.spyOn(target, 'warn')
    return {
      originalBack,
      distinct: second !== first,
      secondCalls: second.mock.calls.length,
      firstCalls: first.mock.calls.length,
      secondKeepsOriginal: target.warn('y'),
    }
  })

  c('a respy after mockRestore is a new mock', () => {
    const first = M.spyOn(target, 'warn')
    target.warn('one')
    first.mockRestore()
    const second = M.spyOn(target, 'warn')
    return { distinct: second !== first, secondCalls: second.mock.calls.length }
  })

  c('restoreAllMocks restores a spy and leaves a plain mock function alone', () => {
    const spy = M.spyOn(target, 'warn')
    const fn = M.fn(() => 'impl')
    fn('a')
    M.restoreAllMocks()
    return { spyRestored: target.warn !== spy, fnCalls: fn.mock.calls.length, fnValue: fn() }
  })

  c('restoreAllMocks does not reset the calls of a spy it restored', () => {
    const spy = M.spyOn(target, 'warn')
    target.warn('one')
    M.restoreAllMocks()
    return { calls: spy.mock.calls.length }
  })
})
