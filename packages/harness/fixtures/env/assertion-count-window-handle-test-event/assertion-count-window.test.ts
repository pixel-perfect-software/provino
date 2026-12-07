// How long a test's passing-assertion count stays open after its last function ends. Each measured
// test starts a chain of `n` promise hops as a function of it ends, and the chain's last hop makes
// one assertion. jest-circus reads the count in its `test_done` handler, so the assertion counts in
// the test only when the chain lands before that; a longer one lands while the spacer after it
// runs, and is counted there. The chain starts as a sync body, an async body, a failing body or the
// test's last afterEach ends.
const LENGTHS = Array.from({ length: 20 }, (_, index) => index + 1)

function chain(n: number): void {
  let hops: Promise<void> = Promise.resolve()
  for (let hop = 0; hop < n; hop++) hops = hops.then(() => {})
  void hops.then(() => {
    expect(n).toBe(n)
  })
}

describe('sync body', () => {
  for (const n of LENGTHS) {
    test(`chain ${n}`, () => {
      chain(n)
    })
    test(`after ${n}`, () => {})
  }
})

describe('async body', () => {
  for (const n of LENGTHS) {
    test(`chain ${n}`, async () => {
      await null
      chain(n)
    })
    test(`after ${n}`, () => {})
  }
})

describe('failing body', () => {
  for (const n of LENGTHS) {
    test(`chain ${n}`, () => {
      chain(n)
      throw new Error('expected')
    })
    test(`after ${n}`, () => {})
  }
})

describe('last afterEach', () => {
  let length: number | undefined
  afterEach(() => {
    if (length !== undefined) chain(length)
    length = undefined
  })
  for (const n of LENGTHS) {
    test(`chain ${n}`, () => {
      length = n
    })
    test(`after ${n}`, () => {})
  }
})
