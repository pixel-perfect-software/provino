// What a jsdom file sees on `window`, `self`, `top` and `parent`, one observation a test.
const KEYS = ['window', 'self', 'top', 'parent'] as const

for (const key of KEYS) {
  const descriptor = (): PropertyDescriptor | undefined =>
    Object.getOwnPropertyDescriptor(globalThis, key)

  test(`${key} is an own accessor property of the global`, () => {
    const d = descriptor()
    expect(d !== undefined && typeof d.get === 'function' && !('value' in d)).toBe(true)
  })

  test(`${key} is an own data property of the global`, () => {
    const d = descriptor()
    expect(d !== undefined && 'value' in d && !('get' in d)).toBe(true)
  })

  test(`${key} is configurable`, () => {
    expect(descriptor()?.configurable).toBe(true)
  })

  test(`${key} is enumerable`, () => {
    expect(descriptor()?.enumerable).toBe(true)
  })

  test(`${key} reads as the global`, () => {
    expect((globalThis as Record<string, unknown>)[key]).toBe(globalThis)
  })
}
