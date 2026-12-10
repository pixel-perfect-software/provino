import { createContext, runInContext } from 'node:vm'
import { createMockRegistry } from '@provino/mock'
import { resolvePolicy } from '@provino/policy'
import { afterEach, describe, expect, it } from 'provino'
import { jestPolicy } from '../dialect.ts'
import { type JestGlobalsHost, jestModuleScope } from './globals.ts'
import { timerHost } from './internal/test-support.ts'
import {
  installJestState,
  JEST_STATE_SYMBOL,
  noteTimeout,
  TEST_TIMEOUT_SYMBOL,
  type TimeoutSymbolsHost,
} from './timeout-symbols.ts'
import { useFileRealm } from './vendor/file-realm.ts'

/** A host with one registry per "file" and a flag for circus's `run_start`. */
function fakeHost(testTimeoutMs?: number): {
  host: TimeoutSymbolsHost
  file: { current: object }
  started: { current: boolean }
} {
  const file = { current: {} }
  const started = { current: false }
  const host: TimeoutSymbolsHost = {
    registry: () => file.current,
    runStarted: () => started.current,
    ...(testTimeoutMs === undefined ? {} : { testTimeoutMs }),
  }
  return { host, file, started }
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

  it('copies a truthy symbol into the state when the run starts', () => {
    const { host, started } = fakeHost(7000)
    installJestState(host)
    noteTimeout(host, 30000)
    expect(state().testTimeout).toBe(7000)
    started.current = true
    expect(state().testTimeout).toBe(30000)
  })

  it('keeps the state when a call comes after the run started, a hook or a test', () => {
    const { host, started } = fakeHost()
    installJestState(host)
    noteTimeout(host, 12345)
    started.current = true
    noteTimeout(host, 999)
    expect(Reflect.get(globalThis, TEST_TIMEOUT_SYMBOL)).toBe(999)
    expect(state().testTimeout).toBe(12345)
  })

  it('keeps the config value when the first call comes after the run started', () => {
    const { host, started } = fakeHost()
    installJestState(host)
    started.current = true
    noteTimeout(host, 30000)
    expect(Reflect.get(globalThis, TEST_TIMEOUT_SYMBOL)).toBe(30000)
    expect(state().testTimeout).toBe(5000)
  })

  it('keeps what run_start copied when the symbol is written to directly afterwards', () => {
    const { host, started } = fakeHost()
    installJestState(host)
    noteTimeout(host, 30000)
    started.current = true
    expect(state().testTimeout).toBe(30000)
    Reflect.set(globalThis, TEST_TIMEOUT_SYMBOL, 1)
    expect(state().testTimeout).toBe(30000)
  })

  it('leaves a zero out of the state', () => {
    const { host, started } = fakeHost(7000)
    installJestState(host)
    noteTimeout(host, 0)
    started.current = true
    expect(state().testTimeout).toBe(7000)
  })

  it('reads a host that cannot say as never started', () => {
    const host: TimeoutSymbolsHost = { registry: () => ({}) }
    installJestState(host)
    noteTimeout(host, 30000)
    expect(state().testTimeout).toBe(5000)
  })

  it('gives each file its own state', () => {
    const { host, file, started } = fakeHost(7000)
    installJestState(host)
    noteTimeout(host, 12345)
    started.current = true
    const first = state()
    expect(first.testTimeout).toBe(12345)
    file.current = {}
    started.current = false
    expect(state()).not.toBe(first)
    expect(state().testTimeout).toBe(7000)
  })

  it('serves a state of its own outside a file, where the registry is not there', () => {
    const { host } = fakeHost(7000)
    const outside: TimeoutSymbolsHost = {
      ...host,
      registry: () => {
        throw new Error('no file is running')
      },
    }
    installJestState(outside)
    const first = state()
    expect(first.testTimeout).toBe(7000)
    expect(state()).toBe(first)
  })

  it('takes a state written to the symbol for the file running now', () => {
    const { host, file } = fakeHost()
    installJestState(host)
    const own = { testTimeout: 1 }
    Reflect.set(globalThis, JEST_STATE_SYMBOL, own)
    expect(Reflect.get(globalThis, JEST_STATE_SYMBOL)).toBe(own)
    file.current = {}
    expect(Reflect.get(globalThis, JEST_STATE_SYMBOL)).not.toBe(own)
  })
})

describe('jestModuleScope and the state symbol', () => {
  const hostWith = (perCallTimeouts: 'apply' | 'ignore'): JestGlobalsHost => ({
    api: Object.create(null) as JestGlobalsHost['api'],
    expect: Object.create(null) as JestGlobalsHost['expect'],
    registry: () => ({}) as ReturnType<JestGlobalsHost['registry']>,
    mocks: () => createMockRegistry(),
    moduleMocks: () => Object.create(null),
    mockPolicy: resolvePolicy(jestPolicy).mock,
    perCallTimeouts,
    ...timerHost(),
  })

  it('defines the state symbol at boot', () => {
    jestModuleScope(hostWith('apply'))
    expect(Object.getOwnPropertySymbols(globalThis)).toContain(JEST_STATE_SYMBOL)
  })

  it('defines none for a runner that applies no per-call timeouts', () => {
    jestModuleScope(hostWith('ignore'))
    expect(Object.getOwnPropertySymbols(globalThis)).not.toContain(JEST_STATE_SYMBOL)
  })
})

describe('at the realm tier: the file context is the global', () => {
  afterEach(() => {
    useFileRealm({})
  })

  it("puts the state on the file's own global and writes the symbol there", () => {
    const realm = runInContext('globalThis', createContext()) as typeof globalThis
    const { host } = fakeHost(7000)
    useFileRealm({ fileRealm: () => realm })
    installJestState(host, realm)
    expect((Reflect.get(realm, JEST_STATE_SYMBOL) as { testTimeout: number }).testTimeout).toBe(
      7000,
    )
    noteTimeout(host, 12345)
    expect(Reflect.get(realm, TEST_TIMEOUT_SYMBOL)).toBe(12345)
    expect(Reflect.get(globalThis, TEST_TIMEOUT_SYMBOL)).toBeUndefined()
  })
})
