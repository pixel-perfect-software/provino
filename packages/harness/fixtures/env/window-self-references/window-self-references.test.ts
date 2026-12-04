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

  test(`${key} has a setter`, () => {
    expect(typeof descriptor()?.set).toBe('function')
  })

  test(`${key} reads as the global`, () => {
    expect((globalThis as Record<string, unknown>)[key]).toBe(globalThis)
  })
}

// Assignment in strict code: a name with a setter on the window is replaced (here by the global
// itself, so nothing else changes), one without throws.
// A function made from text, so it is strict whatever the test file's own mode.
const assign = new Function('key', "'use strict'; globalThis[key] = globalThis") as (
  key: string,
) => void
for (const key of KEYS) {
  test(`assigning ${key} in strict code throws`, () => {
    expect(() => assign(key)).toThrow()
  })

  test(`assigning ${key} in strict code replaces it with a data property`, () => {
    assign(key)
    const d = Object.getOwnPropertyDescriptor(globalThis, key)
    expect(d !== undefined && 'value' in d && d.writable === true).toBe(true)
  })
}
