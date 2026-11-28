describe('suite a', () => {
  beforeAll(() => {})
  beforeEach(() => {})
  afterEach(() => {})
  afterAll(() => {})

  it('passes', () => {
    console.log('hello from a test')
  })

  it('fails', () => {
    expect(1).toBe(2)
  })

  it.skip('skipped', () => {})
  it.todo('todo')
})

it('top', () => {})
