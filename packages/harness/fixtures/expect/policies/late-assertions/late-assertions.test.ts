// Each "leaves" test ends at once and leaves an assertion that lands 60 ms later, while the test
// after it waits 200 ms.
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const later = <T>(value: T, ms: number): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(value), ms))

describe('a late resolves', () => {
  test('leaves its resolves unawaited', () => {
    expect(later(1, 60)).resolves.toBe(1)
  })

  test('waits, then asserts once', async () => {
    await wait(200)
    expect(2).toBe(2)
  })
})

describe('a late assertion in a timer', () => {
  test('leaves a timer that asserts', () => {
    setTimeout(() => {
      expect(3).toBe(3)
    }, 60)
  })

  test('asserts once, then waits', async () => {
    expect(4).toBe(4)
    await wait(200)
  })
})

describe('expect.assertions in the next test', () => {
  test('leaves its resolves unawaited', () => {
    expect(later(5, 60)).resolves.toBe(5)
  })

  test('assertions(1) after a late resolves', async () => {
    expect.assertions(1)
    expect(6).toBe(6)
    await wait(200)
  })

  test('leaves a timer that asserts', () => {
    setTimeout(() => {
      expect(7).toBe(7)
    }, 60)
  })

  test('assertions(1) after a timer asserted', async () => {
    expect.assertions(1)
    expect(8).toBe(8)
    await wait(200)
  })
})

describe('expect.hasAssertions in the next test', () => {
  test('leaves its resolves unawaited', () => {
    expect(later(9, 60)).resolves.toBe(9)
  })

  test('hasAssertions after a late resolves, with none of its own', async () => {
    expect.hasAssertions()
    await wait(200)
  })

  test('leaves a timer that asserts', () => {
    setTimeout(() => {
      expect(10).toBe(10)
    }, 60)
  })

  test('hasAssertions after a timer asserted, with none of its own', async () => {
    expect.hasAssertions()
    await wait(200)
  })
})

describe('landing in a beforeEach', () => {
  test('leaves a timer that asserts', () => {
    setTimeout(() => {
      expect(11).toBe(11)
    }, 60)
  })

  describe('the next test', () => {
    beforeEach(async () => {
      await wait(200)
    })

    test('assertions(1) after its beforeEach', () => {
      expect.assertions(1)
      expect(12).toBe(12)
    })
  })
})

describe('landing between tests', () => {
  test('leaves a timer that asserts', () => {
    setTimeout(() => {
      expect(13).toBe(13)
    }, 60)
  })

  describe('a beforeAll that waits', () => {
    beforeAll(async () => {
      await wait(200)
    })

    test('assertions(1) after the beforeAll', () => {
      expect.assertions(1)
      expect(14).toBe(14)
    })
  })
})

describe('after the last test', () => {
  test('leaves a timer that asserts after the last test', () => {
    setTimeout(() => {
      expect(15).toBe(15)
    }, 60)
  })

  afterAll(async () => {
    await wait(200)
  })
})
