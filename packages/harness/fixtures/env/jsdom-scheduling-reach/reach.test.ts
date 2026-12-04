// A package that picks its scheduler as it loads looks at these, in this order.
const pick = (): string => {
  if (typeof setImmediate === 'function') return 'setImmediate'
  if (typeof MessageChannel !== 'undefined') return 'MessageChannel'
  return 'setTimeout'
}

test(`a scheduler picked here uses ${pick()}`, () => {})

test("jsdom's FileReader still completes", async () => {
  const text = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsText(new Blob(['hello']))
  })
  expect(text).toBe('hello')
})

test('a timer set with setTimeout fires', async () => {
  await new Promise((resolve) => setTimeout(resolve, 1))
})
