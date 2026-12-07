import { afterEach, describe, expect, it } from 'provino'
import {
  installJestState,
  JEST_STATE_SYMBOL,
  noteTimeout,
  TEST_TIMEOUT_SYMBOL,
  type TimeoutSymbolsHost,
} from './timeout-symbols.ts'

/** A host with one registry per "file" and an expect whose state says whether a test runs. */
function fakeHost(testTimeoutMs?: number): {
  host: TimeoutSymbolsHost
  file: { current: object }
  running: { current: boolean }
} {
  const file = { current: {} }
  const running = { current: false }
  const host: TimeoutSymbolsHost = {
    registry: () => file.current,
    expect: { getState: () => (running.current ? { currentTestName: 'a test' } : {}) },
    ...(testTimeoutMs === undefined ? {} : { testTimeoutMs }),
  }
  return { host, file, running }
}

const state = (): { testTimeout: number } => Reflect.get(globalThis, JEST_STATE_SYMBOL)

afterEach(() => {
  Reflect.deleteProperty(globalThis, JEST_STATE_SYMBOL)
  Reflect.deleteProperty(globalThis, TEST_TIMEOUT_SYMBOL)
})

describe('the Jest state and timeout symbols', () => {
  it('puts a state under an unregistered symbol with the policy timeout', () => {
    installJestState(fakeHost(7000).host)
    expect(Symbol.keyFor(JEST_STATE_SYMBOL)).toBeUndefined()
    expect(state().testTimeout).toBe(7000)
  })

  it('defaults to circus 5000 and ignores a 0', () => {
    installJestState(fakeHost(0).host)
    expect(state().testTimeout).toBe(5000)
  })

  it('writes the registered symbol as given, a zero included', () => {
    const { host } = fakeHost()
    installJestState(host)
    noteTimeout(host, 0)
    expect(Reflect.get(globalThis, Symbol.for('TEST_TIMEOUT_SYMBOL'))).toBe(0)
    noteTimeout(host, 12345)
    expect(Reflect.get(globalThis, TEST_TIMEOUT_SYMBOL)).toBe(12345)
  })

  it('copies the symbol into the state when the run starts, and only when truthy', () => {
    const { host, running } = fakeHost(7000)
    installJestState(host)
    noteTimeout(host, 30000)
    expect(state().testTimeout).toBe(7000)
    running.current = true
    expect(state().testTimeout).toBe(30000)
  })

  it('keeps the state when a call comes during a test', () => {
    const { host, running } = fakeHost()
    installJestState(host)
    noteTimeout(host, 12345)
    running.current = true
    noteTimeout(host, 999)
    expect(Reflect.get(globalThis, TEST_TIMEOUT_SYMBOL)).toBe(999)
    expect(state().testTimeout).toBe(12345)
  })

  it('leaves a zero out of the state', () => {
    const { host, running } = fakeHost(7000)
    installJestState(host)
    noteTimeout(host, 0)
    running.current = true
    expect(state().testTimeout).toBe(7000)
  })

  it('gives each file its own state', () => {
    const { host, file, running } = fakeHost(7000)
    installJestState(host)
    noteTimeout(host, 12345)
    running.current = true
    const first = state()
    expect(first.testTimeout).toBe(12345)
    file.current = {}
    running.current = false
    expect(state()).not.toBe(first)
    expect(state().testTimeout).toBe(7000)
  })
})
