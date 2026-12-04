// Each case leaves work that lands 60 ms later, while a test that waits 200 ms is running.
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

// A matcher that fails without throwing: Jest holds its failure back for the test's end.
expect.extend({
  toBeHeldBack(received: unknown) {
    ;(this as unknown as { dontThrow(): void }).dontThrow()
    return { pass: false, message: () => `held back: ${String(received)}` }
  },
})

describe('a late held-back failure', () => {
  test('leaves a timer whose failure is held back', () => {
    setTimeout(() => {
      ;(expect(1) as unknown as { toBeHeldBack(): void }).toBeHeldBack()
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
