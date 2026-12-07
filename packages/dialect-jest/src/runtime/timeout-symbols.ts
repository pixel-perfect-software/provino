// What a library that wants Jest's timeout finds on a file's global, as jest-runtime and jest-circus
// 30.5.2 leave it: `jest.setTimeout(ms)` assigns `globalThis[Symbol.for('TEST_TIMEOUT_SYMBOL')]`
// (`JestGlobals.ts` L280), and circus's state sits under its own `Symbol('JEST_STATE_SYMBOL')`
// (`types.ts`, not registered: a reader finds it by the symbol's description) with `testTimeout`
// the config's (`jestAdapterInit.ts` L79-L81). circus copies the symbol into the state once, at
// `run_start` and only when it is truthy (`eventHandler.ts`), so a call made while a test runs moves
// the symbol and not the state. The state is the mirror's (`createState`), one per file. A native run
// pays nothing: only the Jest dialect's module scope calls `installJestState`.
import { type CircusState, createState } from './circus-mirror.ts'

/** The registered symbol `jest.setTimeout` writes. */
export const TEST_TIMEOUT_SYMBOL: unique symbol = Symbol.for('TEST_TIMEOUT_SYMBOL')

/** jest-circus's `STATE_SYM`: unregistered, as circus makes it. */
export const JEST_STATE_SYMBOL: unique symbol = Symbol('JEST_STATE_SYMBOL')

/** What the symbols need of the worker's host. */
export interface TimeoutSymbolsHost {
  /** The registry of the file running now: one per file, so its state is the file's. */
  registry(): object
  /** The worker's `expect`, whose state says whether a test is running. */
  readonly expect: object
  /** The policy's test timeout: Jest's `testTimeout`, 5000 by default. */
  readonly testTimeoutMs?: number
}

interface Entry {
  readonly state: CircusState
  /** The value `run_start` copied from the symbol: set the first time a call is made while a test runs. */
  latched: number | undefined
}

const DEFAULT_TIMEOUT = 5000

const trackers = new WeakMap<TimeoutSymbolsHost, Tracker>()

interface Tracker {
  readonly files: WeakMap<object, Entry>
  readonly fallback: Entry
}

function running(host: TimeoutSymbolsHost): boolean {
  const getState = Reflect.get(host.expect, 'getState')
  if (typeof getState !== 'function') return false
  const state: unknown = Reflect.apply(getState, host.expect, [])
  return (
    typeof state === 'object' &&
    state !== null &&
    Reflect.get(state, 'currentTestName') !== undefined
  )
}

function symbolValue(): number | undefined {
  const value: unknown = Reflect.get(globalThis, TEST_TIMEOUT_SYMBOL)
  return typeof value === 'number' ? value : undefined
}

function entryFor(host: TimeoutSymbolsHost, tracker: Tracker): Entry {
  let key: object
  try {
    key = host.registry()
  } catch {
    return tracker.fallback
  }
  let entry = tracker.files.get(key)
  if (entry === undefined) {
    entry = makeEntry(host)
    tracker.files.set(key, entry)
  }
  return entry
}

function makeEntry(host: TimeoutSymbolsHost): Entry {
  const base = host.testTimeoutMs || DEFAULT_TIMEOUT
  const state = createState({ testTimeout: base })
  const entry: Entry = { state, latched: undefined }
  // circus's `run_start`: the symbol's value, when truthy, replaces the config's for the run.
  const read = (): number => {
    if (entry.latched !== undefined) return entry.latched
    const called = symbolValue()
    return running(host) && called ? called : base
  }
  Object.defineProperty(state, 'testTimeout', {
    get: read,
    set(value: number) {
      entry.latched = value
    },
    enumerable: true,
    configurable: true,
  })
  return entry
}

/**
 * Puts circus's state on the worker's global under its own symbol, one state per file (the file's
 * registry says which). Called once, as the worker boots, so the property is part of the baseline
 * the environment's restore keeps.
 */
export function installJestState(host: TimeoutSymbolsHost): void {
  const fallback = makeEntry(host)
  const tracker: Tracker = { files: new WeakMap(), fallback }
  trackers.set(host, tracker)
  Object.defineProperty(globalThis, JEST_STATE_SYMBOL, {
    get: () => entryFor(host, tracker).state,
    set(value: CircusState) {
      tracker.files.set(host.registry(), { state: value, latched: undefined })
    },
    enumerable: true,
    configurable: true,
  })
}

/**
 * `jest.setTimeout(ms)`'s write: the value goes on the global's registered symbol as given. A
 * call while a test runs comes after circus's `run_start`, so the state keeps what it had.
 */
export function noteTimeout(host: TimeoutSymbolsHost, timeout: number): void {
  const tracker = trackers.get(host)
  if (tracker !== undefined && running(host)) {
    const entry = entryFor(host, tracker)
    if (entry.latched === undefined) entry.latched = entry.state.testTimeout
  }
  Reflect.set(globalThis, TEST_TIMEOUT_SYMBOL, timeout)
}
