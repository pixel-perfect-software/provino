// testTimeout is 50 ms; each wait is 200 ms.
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

beforeAll(async () => {
  await wait(200)
})

test('a test that runs past testTimeout passes', async () => {
  await wait(200)
  expect(true).toBe(true)
})
