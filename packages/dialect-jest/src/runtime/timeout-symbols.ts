// What a library that wants Jest's timeout finds on a file's global, as jest-runtime and jest-circus
// 30.5.2 leave it: `jest.setTimeout(ms)` assigns `globalThis[Symbol.for('TEST_TIMEOUT_SYMBOL')]`
// (`JestGlobals.ts` L280), and circus's state sits under its own `Symbol('JEST_STATE_SYMBOL')`
// (`types.ts`, not registered: a reader finds it by the symbol's description) with `testTimeout`
// the config's (`jestAdapterInit.ts` L79-L81). circus copies the symbol into the state once, at
// `run_start` (before the first `beforeAll`) and only when it is truthy (`eventHandler.ts`), so a
// call made after that, from a hook or a test, moves the symbol and not the state. The state is the
// mirror's (`createState`), one per file, and only `testTimeout` is filled in beyond circus's
// defaults. A native run pays nothing: only the Jest dialect's module scope calls `installJestState`.
import { type CircusState, createState } from './circus-mirror.ts'

/** The registered symbol `jest.setTimeout` writes. */
export const TEST_TIMEOUT_SYMBOL: unique symbol = Symbol.for('TEST_TIMEOUT_SYMBOL')

/** jest-circus's `STATE_SYM`: unregistered, as circus makes it. */
export const JEST_STATE_SYMBOL: unique symbol = Symbol('JEST_STATE_SYMBOL')

/** What the symbols need of the worker's host. */
export interface TimeoutSymbolsHost {
  /** The registry of the file running now: one per file, so its state is the file's. */
  registry(): object
  /** The policy's test timeout: Jest's `testTimeout`, circus's 5000 when 0 or absent. */
  readonly testTimeoutMs?: number
  /**
   * Whether the file's run has begun (circus's `run_start`). Optional: a host that cannot say (the
   * harness's unused one) is read as never started.
   */
  runStarted?(): boolean
}

interface Entry {
  readonly state: CircusState
  /** What `run_start` copied from the symbol: set by the first call made once the run has started. */
  latched: number | undefined
}

const trackers = new WeakMap<TimeoutSymbolsHost, WeakMap<object, Entry>>()

/** What says which file is running: its registry, or the host itself when there is none (outside a file). */
function keyOf(host: TimeoutSymbolsHost): object {
  try {
    return host.registry()
  } catch {
    return host
  }
}

function symbolValue(): number | undefined {
  const value: unknown = Reflect.get(globalThis, TEST_TIMEOUT_SYMBOL)
  return typeof value === 'number' ? value : undefined
}

function makeEntry(host: TimeoutSymbolsHost): Entry {
  const state = createState(host.testTimeoutMs ? { testTimeout: host.testTimeoutMs } : {})
  const base = state.testTimeout
  const entry: Entry = { state, latched: undefined }
  // circus's `run_start`: the symbol's value, when truthy, replaces the config's for the run.
  const read = (): number => {
    if (entry.latched !== undefined) return entry.latched
    return host.runStarted?.() === true ? symbolValue() || base : base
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

function entryFor(host: TimeoutSymbolsHost, files: WeakMap<object, Entry>): Entry {
  const key = keyOf(host)
  let entry = files.get(key)
  if (entry === undefined) {
    entry = makeEntry(host)
    files.set(key, entry)
  }
  return entry
}

/**
 * Puts circus's state on the worker's global under its own symbol, one state per file (the file's
 * registry says which). Called once, as the worker boots, so the property is part of the baseline
 * the environment's restore keeps.
 */
export function installJestState(host: TimeoutSymbolsHost): void {
  const files = new WeakMap<object, Entry>()
  trackers.set(host, files)
  Object.defineProperty(globalThis, JEST_STATE_SYMBOL, {
    get: () => entryFor(host, files).state,
    set(value: CircusState) {
      files.set(keyOf(host), { state: value, latched: undefined })
    },
    enumerable: true,
    configurable: true,
  })
}

/**
 * `jest.setTimeout(ms)`'s write: the value goes on the global's registered symbol as given. A call
 * after the run has started (from a hook or a test) comes after circus's `run_start`, so the state
 * keeps what it was given there.
 */
export function noteTimeout(host: TimeoutSymbolsHost, timeout: number): void {
  const files = trackers.get(host)
  if (files !== undefined && host.runStarted?.() === true) {
    const entry = entryFor(host, files)
    if (entry.latched === undefined) entry.latched = entry.state.testTimeout
  }
  Reflect.set(globalThis, TEST_TIMEOUT_SYMBOL, timeout)
}
