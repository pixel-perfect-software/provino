describe('group', () => {
  it('fails equality', () => {
    expect(1).toBe(2)
  })

  it('throws <special> & "chars"', () => {
    throw new TypeError('bad value')
  })
})

describe('hooked', () => {
  beforeAll(() => {
    throw new Error('setup broke')
  })

  it('never runs', () => {})
})
