// Switching between Jest's modern and legacy fake timers. jest-runtime acts on the implementation
// in use only, so the other one stays installed: each case ends by switching to it and putting the
// real timers back, so the next case starts on real timers.
type Timers = Record<string, (...args: unknown[]) => unknown>
const M = jest as unknown as Timers
const modern = () => M.useFakeTimers({ now: 1000 })
const legacy = () => M.useFakeTimers({ legacyFakeTimers: true })

/** What the timers look like now: Date, setTimeout, and whether a queued microtask has run. */
const state = async (): Promise<unknown> => {
  let ran = false
  queueMicrotask(() => {
    ran = true
  })
  await null
  await null
  return {
    dateFaked: Date.now() < 1_000_000_000_000,
    setTimeoutMock: jest.isMockFunction(setTimeout),
    setTimeoutSinon: 'clock' in setTimeout,
    microtaskRan: ran,
  }
}

test('modern, then legacy, then useRealTimers', async () => {
  modern()
  const afterModern = await state()
  legacy()
  const afterLegacy = await state()
  M.useRealTimers()
  const afterReal = await state()
  modern()
  M.useRealTimers()
  await observe('modern, then legacy, then useRealTimers', () => ({
    afterModern,
    afterLegacy,
    afterReal,
  }))
})

test('legacy, then modern, then useRealTimers', async () => {
  legacy()
  const afterLegacy = await state()
  modern()
  const afterModern = await state()
  M.useRealTimers()
  const afterReal = await state()
  legacy()
  M.useRealTimers()
  await observe('legacy, then modern, then useRealTimers', () => ({
    afterLegacy,
    afterModern,
    afterReal,
  }))
})
