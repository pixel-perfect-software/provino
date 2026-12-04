// A server-render simulation: the getter of a name is replaced and put back.
for (const key of ['window', 'self', 'top', 'parent']) {
  test(`a getter spy on ${key} replaces it and restores it`, () => {
    const spy = jest.spyOn(globalThis, key as 'window', 'get').mockReturnValue(undefined as never)
    try {
      expect((globalThis as Record<string, unknown>)[key]).toBeUndefined()
    } finally {
      spy.mockRestore()
    }
    expect((globalThis as Record<string, unknown>)[key]).toBe(globalThis)
  })
}
