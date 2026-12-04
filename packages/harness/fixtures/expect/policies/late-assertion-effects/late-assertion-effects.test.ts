// Each case leaves work that lands 60 ms later, while a test that waits 200 ms is running.
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

// Released by the last test: its chain was made at module scope, so it runs outside any test.
let releaseModule = (): void => {}
const moduleGate = new Promise<void>((resolve) => {
  releaseModule = resolve
})
moduleGate
  .then(() => wait(60))
  .then(() => {
    expect(1).toBe(1)
  })

describe('a late expect.assertions', () => {
  test('leaves a timer that sets assertions(3)', () => {
    setTimeout(() => {
      expect.assertions(3)
    }, 60)
  })

  test('asserts once, then waits', async () => {
    expect(2).toBe(2)
    await wait(200)
  })
})

describe('a late expect.hasAssertions', () => {
  test('leaves a timer that calls hasAssertions', () => {
    setTimeout(() => {
      expect.hasAssertions()
    }, 60)
  })

  test('asserts nothing, then waits', async () => {
    await wait(200)
  })
})

describe('a timer a beforeAll left', () => {
  beforeAll(() => {
    setTimeout(() => {
      expect(3).toBe(3)
    }, 60)
  })

  test('assertions(1), then waits', async () => {
    expect.assertions(1)
    expect(4).toBe(4)
    await wait(200)
  })

  test('assertions(1) in the test after', () => {
    expect.assertions(1)
    expect(5).toBe(5)
  })
})

describe('a timer a describe body left', () => {
  let release = (): void => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  gate
    .then(() => wait(60))
    .then(() => {
      expect(6).toBe(6)
    })

  test('assertions(1), releases the timer, then waits', async () => {
    expect.assertions(1)
    expect(7).toBe(7)
    release()
    await wait(200)
  })

  test('assertions(1) in the test after', () => {
    expect.assertions(1)
    expect(8).toBe(8)
  })
})

describe('a timer the module scope left', () => {
  test('assertions(1), releases the timer, then waits', async () => {
    expect.assertions(1)
    expect(9).toBe(9)
    releaseModule()
    await wait(200)
  })

  test('assertions(1) in the test after', () => {
    expect.assertions(1)
    expect(10).toBe(10)
  })
})
