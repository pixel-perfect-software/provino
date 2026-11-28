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

let calls = 0

it('flaky', { retry: 2 }, () => {
  calls++
  expect(calls).toBe(2)
})

it('with meta', { meta: { owner: 'team-a' } }, () => {})

it('annotated', async ({ annotate }) => {
  await annotate('a note', 'notice')
})
