// Jest's legacy fake timers through `jest`. Each case installs them and puts the real timers back.
// The legacy clock belongs to the file: its time and its queues carry from one case to the next.
type Timers = Record<string, (...args: unknown[]) => unknown>
const M = jest as unknown as Timers
const real = { setTimeout, clearTimeout, setInterval, setImmediate, nextTick: process.nextTick }
type MockLike = { mock: { calls: unknown[][] } }
const calls = (fn: unknown): number => (fn as MockLike).mock.calls.length
const legacy = () => M.useFakeTimers({ legacyFakeTimers: true })
const failure = (run: () => unknown): unknown => {
  try {
    run()
    return 'no error'
  } catch (error) {
    return { name: (error as Error).name, message: (error as Error).message }
  }
}
const rejection = async (run: () => unknown): Promise<unknown> => {
  try {
    await run()
    return 'no error'
  } catch (error) {
    return { name: (error as Error).name, message: (error as Error).message }
  }
}

const c = (id: string, run: () => unknown) => {
  test(id, async () => {
    try {
      await observe(id, run)
    } finally {
      M.useRealTimers()
    }
  })
}

c('the clock starts at 0 and Date stays real', () => {
  legacy()
  return { now: M.now(), realDate: Date.now() > 1_000_000_000_000 }
})

c('the timer globals are mock functions', () => {
  legacy()
  const names = [
    'setTimeout',
    'clearTimeout',
    'setInterval',
    'clearInterval',
    'setImmediate',
    'clearImmediate',
  ]
  const g = globalThis as unknown as Record<string, unknown>
  const mocks = Object.fromEntries(names.map((name) => [name, jest.isMockFunction(g[name])]))
  setTimeout(() => {}, 10)
  setTimeout(() => {}, 20)
  return {
    mocks,
    nextTick: jest.isMockFunction(process.nextTick),
    setTimeoutCalls: calls(setTimeout),
    firstCallDelay: (setTimeout as unknown as MockLike).mock.calls[0]?.[1],
  }
})

c('setTimeout returns a timer object that clearTimeout takes', () => {
  legacy()
  M.clearAllTimers()
  const fired: string[] = []
  const id = setTimeout(() => fired.push('cleared'), 10)
  setTimeout(() => fired.push('kept'), 20)
  clearTimeout(id)
  M.runAllTimers()
  const timer = id as unknown as { ref?: () => unknown; unref?: () => unknown }
  return {
    type: typeof id,
    ref: typeof timer.ref === 'function' && timer.ref() === timer,
    unref: typeof timer.unref === 'function' && timer.unref() === timer,
    fired,
  }
})

c('runAllTimers runs nested timers in time order and moves the clock', () => {
  legacy()
  M.clearAllTimers()
  const start = M.now() as number
  const fired: string[] = []
  setTimeout(() => {
    fired.push('a@100')
    setTimeout(() => fired.push('c@150'), 50)
  }, 100)
  setTimeout(() => fired.push('b@120'), 120)
  setImmediate(() => fired.push('immediate'))
  process.nextTick(() => fired.push('tick'))
  M.runAllTimers()
  return { fired, elapsed: (M.now() as number) - start, count: M.getTimerCount() }
})

c('runOnlyPendingTimers leaves the timers a callback adds', () => {
  legacy()
  M.clearAllTimers()
  const fired: string[] = []
  setTimeout(() => {
    fired.push('first')
    setTimeout(() => fired.push('added'), 0)
  }, 10)
  setInterval(() => fired.push('interval'), 30)
  M.runOnlyPendingTimers()
  const after = [...fired]
  const count = M.getTimerCount()
  M.clearAllTimers()
  return { after, count }
})

c('advanceTimersByTime fires what falls due and counts an interval', () => {
  legacy()
  M.clearAllTimers()
  const start = M.now() as number
  const fired: string[] = []
  setInterval(() => fired.push('tick'), 10)
  setTimeout(() => fired.push('timeout'), 25)
  M.advanceTimersByTime(35)
  const elapsed = (M.now() as number) - start
  M.clearAllTimers()
  return { fired, elapsed }
})

c('advanceTimersToNextTimer moves to the next timers', () => {
  legacy()
  M.clearAllTimers()
  const fired: number[] = []
  for (const ms of [10, 20, 30]) setTimeout(() => fired.push(ms), ms)
  M.advanceTimersToNextTimer(2)
  const afterTwo = [...fired]
  M.advanceTimersToNextTimer()
  return { afterTwo, afterOneMore: fired, count: M.getTimerCount() }
})

c('runAllTicks runs the faked nextTick queue at once', () => {
  legacy()
  const log: string[] = []
  process.nextTick(() => log.push('one'))
  process.nextTick((value: string) => log.push(value), 'two')
  const before = [...log]
  const count = M.getTimerCount()
  M.runAllTicks()
  return { before, count, after: log, countAfter: M.getTimerCount() }
})

c('runAllImmediates runs the faked setImmediate queue', () => {
  legacy()
  const log: string[] = []
  setImmediate(() => log.push('one'))
  const cancelled = setImmediate(() => log.push('cancelled'))
  clearImmediate(cancelled)
  setImmediate((value: string) => log.push(value), 'two')
  const count = M.getTimerCount()
  M.runAllImmediates()
  return { count, log, countAfter: M.getTimerCount() }
})

c('clearAllTimers drops timers and immediates and keeps ticks', () => {
  legacy()
  setTimeout(() => {}, 10)
  setInterval(() => {}, 10)
  setImmediate(() => {})
  process.nextTick(() => {})
  const before = M.getTimerCount()
  M.clearAllTimers()
  const after = M.getTimerCount()
  M.runAllTicks()
  return { before, after, afterTicks: M.getTimerCount() }
})

c('a second install keeps the pending timers and the mocks are new', () => {
  legacy()
  M.clearAllTimers()
  setTimeout(() => {}, 10)
  const first = setTimeout
  legacy()
  return { count: M.getTimerCount(), sameMock: first === setTimeout, calls: calls(setTimeout) }
})

c('clearAllMocks clears the timer mocks and keeps their timers', () => {
  legacy()
  M.clearAllTimers()
  const fired: string[] = []
  setTimeout(() => fired.push('timer'), 10)
  jest.clearAllMocks()
  const callsAfterClear = calls(setTimeout)
  M.runAllTimers()
  return { callsAfterClear, fired }
})

c('runAllTimers gives up after 100000 timers', () => {
  legacy()
  M.clearAllTimers()
  setInterval(() => {}, 1)
  const error = failure(() => M.runAllTimers())
  M.clearAllTimers()
  return error
})

c('runAllTicks gives up after 100000 ticks', () => {
  legacy()
  let n = 0
  const again = (): void => {
    if (++n < 100_005) process.nextTick(again)
  }
  process.nextTick(again)
  const error = failure(() => M.runAllTicks())
  M.runAllTicks()
  return { error, n }
})

c('the APIs legacy timers do not have throw', async () => {
  legacy()
  return {
    setSystemTime: failure(() => M.setSystemTime(0)),
    getRealSystemTime: failure(() => M.getRealSystemTime()),
    advanceTimersToNextFrame: failure(() => M.advanceTimersToNextFrame()),
    setTimerTickMode: failure(() => M.setTimerTickMode({ mode: 'manual' })),
    advanceTimersByTimeAsync: await rejection(() => M.advanceTimersByTimeAsync(10)),
    advanceTimersToNextTimerAsync: await rejection(() => M.advanceTimersToNextTimerAsync()),
    runAllTimersAsync: await rejection(() => M.runAllTimersAsync()),
    runOnlyPendingTimersAsync: await rejection(() => M.runOnlyPendingTimersAsync()),
  }
})

c('useRealTimers puts the real globals back', () => {
  legacy()
  M.useRealTimers()
  return {
    setTimeout: setTimeout === real.setTimeout,
    clearTimeout: clearTimeout === real.clearTimeout,
    setInterval: setInterval === real.setInterval,
    setImmediate: setImmediate === real.setImmediate,
    nextTick: process.nextTick === real.nextTick,
    mock: jest.isMockFunction(setTimeout),
  }
})

c('an advance call while legacy timers are real warns', () => {
  legacy()
  M.useRealTimers()
  const warnings: string[] = []
  const warn = console.warn
  console.warn = (message: string) => {
    warnings.push(String(message).split('\n')[0] ?? '')
  }
  try {
    M.runAllTimers()
  } finally {
    console.warn = warn
  }
  return warnings
})
