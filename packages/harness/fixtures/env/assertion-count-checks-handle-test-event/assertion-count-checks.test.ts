// Whether `expect.assertions(1)` and `expect.hasAssertions()` see an assertion a promise chain makes
// after the test's body returned. Each measured test asks for one and starts a chain of `n` hops whose
// last hop asserts once; a spacer test follows it. jest-circus checks them in its `test_done`
// handler, where it reads the passing count, so a chain that lands before then meets the check.
const LENGTHS = Array.from({ length: 20 }, (_, index) => index + 1)

function chain(n: number): void {
  let hops: Promise<void> = Promise.resolve()
  for (let hop = 0; hop < n; hop++) hops = hops.then(() => {})
  void hops.then(() => {
    expect(n).toBe(n)
  })
}

describe('assertions(1)', () => {
  for (const n of LENGTHS) {
    test(`chain ${n}`, () => {
      expect.assertions(1)
      chain(n)
    })
    test(`after ${n}`, () => {})
  }
})

describe('hasAssertions', () => {
  for (const n of LENGTHS) {
    test(`chain ${n}`, () => {
      expect.hasAssertions()
      chain(n)
    })
    test(`after ${n}`, () => {})
  }
})
