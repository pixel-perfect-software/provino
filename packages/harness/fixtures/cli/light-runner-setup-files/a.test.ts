// The larger file, so both runners run it first (Jest orders files by size).
// Each title is what the file saw; the second test follows the first, so a kept afterEach would have run.
test(`a: the setup file was evaluated ${globalThis.setupEvaluations} time(s) and its default export called ${globalThis.setupCalls} time(s)`, () => {
  expect(globalThis.setupEvaluations).toBe(1)
})

test(`a: the setup file's afterEach ran ${String(globalThis.afterEachRuns)} time(s) before this file's second test`, () => {
  expect(globalThis.afterEachRuns).toBe(0)
})
