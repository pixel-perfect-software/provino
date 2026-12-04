// Each case leaves work that lands 60 ms later, while a test that waits 200 ms is running.
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe('a late soft failure', () => {
  test('leaves a timer with a failing soft assertion', () => {
    setTimeout(() => {
      expect.soft(1).toBe(2)
    }, 60)
  })

  test('asserts once, then waits', async () => {
    expect(2).toBe(2)
    await wait(200)
  })

  test('the test after', () => {
    expect(3).toBe(3)
  })
})

describe('onTestFinished', () => {
  test('assertions(1) with one more in onTestFinished', () => {
    expect.assertions(1)
    onTestFinished(() => {
      expect(4).toBe(4)
    })
    expect(5).toBe(5)
  })

  test('a soft failure in onTestFinished', () => {
    onTestFinished(() => {
      expect.soft(6).toBe(7)
    })
    expect(8).toBe(8)
  })

  test('assertions(1) in the test after', () => {
    expect.assertions(1)
    expect(9).toBe(9)
  })
})
