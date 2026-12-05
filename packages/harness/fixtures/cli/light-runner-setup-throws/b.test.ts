test(`b: the first setup's default export was called ${globalThis.countCalls} time(s), the second's ${globalThis.throwCalls}`, () => {
  expect(globalThis.countCalls).toBe(2)
})
