// `timers.legacy` (D240, `compat`): Jest 30.5's legacy fake timers, which `@provino/timers` routes to
// while `legacyFakeTimers: true` is in use. A shim, as `@provino/snapshot/printer` is: the worker
// loads this module with the rest of the runtime, and the vendored implementation
// (`@provino/dialect-jest/internal/legacy-timers`) loads, synchronously, as `require(esm)`, only
// when a clock first needs it. A project that never asks for legacy timers never loads it.
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import type { GlobalsHost, LegacyTimersFactory } from '@provino/types'

/** What the implementation's entry exports, as far as this shim calls it. */
interface Implementation {
  createJestLegacyClock(
    env: object,
    realTimers: Readonly<Record<string, unknown>>,
    host: GlobalsHost,
  ): object
}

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
 * The Jest dialect's legacy fake timers for one environment global, made on first use.
 * @public
 */
export const jestLegacyTimers: LegacyTimersFactory = (env, realTimers, host) =>
  implementation().createJestLegacyClock(env, realTimers, host as GlobalsHost)
