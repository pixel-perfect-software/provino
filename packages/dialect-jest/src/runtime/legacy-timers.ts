// `timers.legacy` (D240, `compat`): Jest 30.5's legacy fake timers, which `@provino/timers` routes to
// while `legacyFakeTimers: true` is in use. A shim, as `@provino/snapshot/printer` is: the worker
// loads this module with the rest of the runtime, and the vendored implementation
// (`@provino/dialect-jest/internal/legacy-timers`) loads, synchronously, as `require(esm)`, only
// when a clock first needs it. A project that never asks for legacy timers never loads it.
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import type { FakeClock } from '@provino/timers'
import type { GlobalsHost, LegacyTimersFactory } from '@provino/types'

/**
 * What the implementation's entry exports, as far as this shim calls it. Written out, not
 * `typeof import(...)`: the boundaries manifest gives this node no edge to `./internal/legacy-timers`,
 * which it reaches by `require` alone.
 */
interface Implementation {
  createJestLegacyClock(
    env: object,
    realTimers: Readonly<Record<string, unknown>>,
    host: GlobalsHost,
  ): FakeClock
}

/** The scheduling globals legacy timers replace, and put back. */
const REPLACED = [
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'setImmediate',
  'clearImmediate',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const

let loaded: Implementation | undefined

/** The implementation, loaded the first time a clock asks for it. */
function implementation(): Implementation {
  if (loaded === undefined) {
    // Resolved by name, so a built add-on points it at its own file.
    const path = fileURLToPath(import.meta.resolve('@provino/dialect-jest/internal/legacy-timers'))
    loaded = createRequire(import.meta.url)(path) as Implementation
  }
  return loaded
}

/**
 * The Jest dialect's legacy fake timers for one environment global. The real timers are read now,
 * as the worker makes the file's clock: Jest's environment builds its legacy timers before anything
 * is faked, so they put the real globals back even when made later, over the modern fakes. The
 * implementation is made when the clock first calls the function returned.
 * @public
 */
export const jestLegacyTimers: LegacyTimersFactory = (env, host) => {
  const global = env as typeof globalThis
  const scope = env as Readonly<Record<string, unknown>>
  const realTimers: Record<string, unknown> = { nextTick: global.process?.nextTick }
  for (const name of REPLACED) realTimers[name] = scope[name]
  return () => implementation().createJestLegacyClock(env, realTimers, host as GlobalsHost)
}
