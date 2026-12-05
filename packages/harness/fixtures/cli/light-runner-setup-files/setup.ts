// Evaluated once per worker; its afterEach hook is dropped before every test file.
globalThis.setupEvaluations = (globalThis.setupEvaluations ?? 0) + 1
globalThis.afterEachRuns = 0
afterEach(() => {
  globalThis.afterEachRuns += 1
})

export default function setup() {
  globalThis.setupCalls = (globalThis.setupCalls ?? 0) + 1
}
