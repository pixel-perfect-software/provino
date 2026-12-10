// What a library that wants Jest's timeout finds on a file's global, as jest-runtime and jest-circus
// 30.5.2 leave it: `jest.setTimeout(ms)` assigns `globalThis[Symbol.for('TEST_TIMEOUT_SYMBOL')]`
// (`JestGlobals.ts` L280), and circus's state sits under its own `Symbol('JEST_STATE_SYMBOL')`
// (`types.ts`, not registered: a reader finds it by the symbol's description) with `testTimeout`
// the config's (`jestAdapterInit.ts` L79-L81). circus copies the symbol into the state once, at
// `run_start` (before the first `beforeAll`) and only when it is truthy (`eventHandler.ts`), so a
// call made after that, from a hook or a test, moves the symbol and not the state. The state is the
// mirror's (`createState`), one per file, and only `testTimeout` is filled in beyond circus's
// defaults. A native run pays nothing: only the Jest dialect's module scope calls `installJestState`.
// "The global" is the file's (`fileGlobal`): the worker's, or at the `realm` tier the file's own
// context, where jest-runtime writes the symbol and circus leaves its state.
import type { GlobalsHost } from '@provino/types'
import { type CircusState, createState } from './circus-mirror.ts'
import { fileGlobal } from './vendor/file-realm.ts'

/** The registered symbol `jest.setTimeout` writes. */
export const TEST_TIMEOUT_SYMBOL: unique symbol = Symbol.for('TEST_TIMEOUT_SYMBOL')

/** jest-circus's `STATE_SYM`: unregistered, as circus makes it. */
export const JEST_STATE_SYMBOL: unique symbol = Symbol('JEST_STATE_SYMBOL')

/**
 * What the symbols need of the worker's host. `runStarted` is optional: a host that cannot say (the
 * harness's unused one) is read as never started. `registry` is the file's, one per file, so its
 * state is the file's.
 */
export type TimeoutSymbolsHost = Pick<GlobalsHost, 'testTimeoutMs' | 'runStarted'> & {
  registry(): object
}

interface Entry {
  readonly state: CircusState
  /** What `run_start` copied from the symbol: set once the run has started, by a read or a call. */
  latched: number | undefined
  /** The state's `testTimeout`: latches what the symbol holds the first time it is read after the run starts. */
  read(): number
}

/** Each file's entry, by what `keyOf` says. */
const entries = new WeakMap<object, Entry>()

/** The hosts `installJestState` was called for: only they note a call. */
const installed = new WeakSet<object>()

/** What says which file is running: its registry, or the host itself when there is none (outside a file). */
function keyOf(host: TimeoutSymbolsHost): object {
  try {
    return host.registry()
  } catch {
    return host
  }
}

function symbolValue(): number | undefined {
  const value: unknown = Reflect.get(fileGlobal(), TEST_TIMEOUT_SYMBOL)
  return typeof value === 'number' ? value : undefined
}

function makeEntry(host: TimeoutSymbolsHost): Entry {
  const state = createState(host.testTimeoutMs ? { testTimeout: host.testTimeoutMs } : {})
  const base = state.testTimeout
  // circus's `run_start`: the symbol's value, when truthy, replaces the config's for the run, once.
  const entry: Entry = {
    state,
    latched: undefined,
    read() {
      if (entry.latched !== undefined) return entry.latched
      if (host.runStarted?.() !== true) return base
      entry.latched = symbolValue() || base
      return entry.latched
    },
  }
  Object.defineProperty(state, 'testTimeout', {
    get: () => entry.read(),
    set(value: number) {
      entry.latched = value
    },
    enumerable: true,
    configurable: true,
  })
  return entry
}

function entryFor(host: TimeoutSymbolsHost): Entry {
  const key = keyOf(host)
  let entry = entries.get(key)
  if (entry === undefined) {
    entry = makeEntry(host)
    entries.set(key, entry)
  }
  return entry
}

/**
 * Puts circus's state on `target` under its own symbol, one state per file (the file's registry
 * says which). Called once on the worker's global, as the worker boots, so the property is part of
 * the baseline the environment's restore keeps; and at the `realm` tier on each file's own global,
 * before the file runs.
 */
export function installJestState(host: TimeoutSymbolsHost, target: object = globalThis): void {
  installed.add(host)
  Object.defineProperty(target, JEST_STATE_SYMBOL, {
    get: () => entryFor(host).state,
    set(value: CircusState) {
      entries.set(keyOf(host), { state: value, latched: undefined, read: () => value.testTimeout })
    },
    enumerable: true,
    configurable: true,
  })
}

/**
 * `jest.setTimeout(ms)`'s write: the value goes on the global's registered symbol as given. A call
 * after the run has started (from a hook or a test) comes after circus's `run_start`, so the state
 * keeps what it was given there: it is read before the symbol moves.
 */
export function noteTimeout(host: TimeoutSymbolsHost, timeout: number): void {
  if (installed.has(host) && host.runStarted?.() === true) entryFor(host).read()
  Reflect.set(fileGlobal(), TEST_TIMEOUT_SYMBOL, timeout)
}
