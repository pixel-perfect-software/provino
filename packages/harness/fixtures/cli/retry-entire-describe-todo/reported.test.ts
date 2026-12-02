let attempt = 0

describe('retried', () => {
  jest.retryTimes(1, { entireDescribe: true })
  beforeAll(() => {
    attempt++
  })

  test('fails first', () => {
    expect(attempt).toBe(2)
  })

  test.todo('written later')

  test.skip('skipped', () => {})
})
