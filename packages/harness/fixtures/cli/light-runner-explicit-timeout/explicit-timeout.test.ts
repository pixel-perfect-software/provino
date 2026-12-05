// Each timeout given here is 50 ms; each wait is 200 ms.
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

beforeAll(async () => {
  await wait(200)
}, 50)

beforeEach(async () => {
  await wait(200)
}, 50)

test('a test whose own timeout is shorter than its wait passes', async () => {
  await wait(200)
  expect(true).toBe(true)
}, 50)

test(`jest.setTimeout is ${typeof (jest as { setTimeout?: unknown }).setTimeout}`, () => {
  expect(true).toBe(true)
})
