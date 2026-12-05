// The parse runs on the timers the module found when it loaded: oxc-parser's raw transfer schedules
// its buffer cache's clearing through the global `setTimeout`, and a test's fake timers (Jest's
// legacy ones record every call on a mock) may be on the global while a file is transformed.
import { expect, test } from 'provino'
import { parseSync } from './parse-sync.ts'

test('a parse while the global setTimeout and clearTimeout are fakes calls neither', () => {
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout }
  const calls: string[] = []
  const fakeSetTimeout = ((): never => {
    calls.push('setTimeout')
    throw new Error('a parse scheduled on the fake setTimeout')
  }) as unknown as typeof setTimeout
  const fakeClearTimeout = ((): void => {
    calls.push('clearTimeout')
  }) as typeof clearTimeout
  globalThis.setTimeout = fakeSetTimeout
  globalThis.clearTimeout = fakeClearTimeout
  try {
    const parsed = parseSync('a.ts', 'const a: number = 1\nexport { a }\n', {
      experimentalRawTransfer: true,
    } as Parameters<typeof parseSync>[2])
    expect(parsed.errors).toEqual([])
    expect(globalThis.setTimeout).toBe(fakeSetTimeout)
    expect(globalThis.clearTimeout).toBe(fakeClearTimeout)
  } finally {
    globalThis.setTimeout = real.setTimeout
    globalThis.clearTimeout = real.clearTimeout
  }
  expect(calls).toEqual([])
})
