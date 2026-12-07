// @provino/dialect-jest/internal/legacy-timers: Jest 30.5's legacy fake timers (D240, `compat`), as
// the `FakeClock` `@provino/timers` routes to while `legacyFakeTimers: true` is in use. The class is
// the vendored `legacyFakeTimers.ts`; this file is the wiring Jest's environment and runtime do
// around it. It loads only when a test or the config asks for legacy timers: the runtime's
// `jestLegacyTimers` requires it then (`../runtime/legacy-timers.ts`).
import { createMockFn, type MockRegistry, type UnknownFunction } from '@provino/mock'
import type { FakeClock } from '@provino/timers'
import type { GlobalsHost } from '@provino/types'
import type { ModuleMocker } from 'jest-mock'
import LegacyFakeTimers, { type TimerAPI } from './vendor/jest-fake-timers/legacyFakeTimers.ts'

/**
 * The legacy clock's members a `FakeClock` has no name for.
 * @internal
 */
export interface JestLegacyClock extends FakeClock {
  /** `jest.runAllImmediates()`: the faked `setImmediate` queue, run at once. */
  runAllImmediates(): void
}

/** A Node timer as `jest-environment-node` 30.5.2 hands it out (`index.ts` L77-L85). */
interface NodeTimerRef {
  readonly id: number
  ref(): NodeTimerRef
  unref(): NodeTimerRef
}

/** `jest-environment-node`'s `timerIdToRef` and `timerRefToId` (`index.ts` L77-L87). */
const NODE_TIMERS = {
  idToRef: (id: number): NodeTimerRef => ({
    id,
    ref() {
      return this
    },
    unref() {
      return this
    },
  }),
  refToId: (ref: unknown): number | undefined => (ref as NodeTimerRef | undefined)?.id,
}

/** `jest-environment-jsdom-abstract`'s: the id is the handle (`index.ts` L162-L165). */
const WINDOW_TIMERS = {
  idToRef: (id: number): unknown => id,
  refToId: (ref: unknown): number | undefined => (typeof ref === 'number' ? ref : undefined),
}

/** A member Jest's runtime refuses under legacy timers, with its text (`JestGlobals.ts` L308-L447). */
const refuse = (member: string) => (): never => {
  throw new TypeError(`\`jest.${member}()\` is not available when using legacy fake timers.`)
}

/** The same for an async member: Jest's are `async` functions, so the call rejects. */
const refuseAsync = (member: string): (() => Promise<never>) => {
  const refused = refuse(member)
  return async () => refused()
}

/**
 * Jest's legacy fake timers on `env`, as a `FakeClock`. Each timer function is a mock function made
 * in the mock registry of the file running when it is installed (Jest makes them with the
 * environment's `ModuleMocker`, the one `jest.fn` uses), so `jest.clearAllMocks` clears them too.
 * A window global (one with a `document`) hands out numbers, as Jest's jsdom environment does;
 * any other the Node environment's timer objects.
 * @internal
 */
export function createJestLegacyClock(
  env: object,
  realTimers: Readonly<Record<string, unknown>>,
  host: GlobalsHost,
): JestLegacyClock {
  const global = env as typeof globalThis
  const timers = new LegacyFakeTimers<unknown>({
    // A global without the animation-frame functions is fine: the class checks for each.
    global: global as ConstructorParameters<typeof LegacyFakeTimers>[0]['global'],
    moduleMocker: {
      // Provino's `Mock` is not jest-mock's type, though it is the same thing at run time.
      fn: ((impl: UnknownFunction) =>
        createMockFn(host.mockPolicy, host.mocks() as MockRegistry, {
          impl,
        })) as unknown as ModuleMocker['fn'],
    },
    timerConfig: 'document' in global ? WINDOW_TIMERS : NODE_TIMERS,
    // jest-message-util relativizes a frame against `rootDir`; Jest passes the project's config.
    config: { rootDir: process.cwd(), testMatch: [] },
    timerAPIs: realTimers as unknown as TimerAPI,
  })
  let installed = false
  const clearAll = (): void => timers.clearAllTimers()
  return {
    install() {
      timers.useFakeTimers()
      installed = true
    },
    uninstall() {
      timers.useRealTimers()
      installed = false
    },
    dispose() {
      // Jest's environment disposes them and drops its global; Provino keeps the global, so the
      // real timers go back first.
      if (installed) timers.useRealTimers()
      installed = false
      timers.dispose()
    },
    isInstalled: () => installed,
    advanceBy: (ms) => timers.advanceTimersByTime(ms),
    advanceByAsync: refuseAsync('advanceTimersByTimeAsync'),
    next: (steps) => timers.advanceTimersToNextTimer(steps),
    nextAsync: refuseAsync('advanceTimersToNextTimerAsync'),
    nextFrame: refuse('advanceTimersToNextFrame'),
    runAll: () => timers.runAllTimers(),
    runAllAsync: refuseAsync('runAllTimersAsync'),
    runPending: () => timers.runOnlyPendingTimers(),
    runPendingAsync: refuseAsync('runOnlyPendingTimersAsync'),
    runMicrotasks: () => timers.runAllTicks(),
    runAllImmediates: () => timers.runAllImmediates(),
    clearAll,
    count: () => timers.getTimerCount(),
    reset: clearAll,
    setSystemTime: refuse('setSystemTime'),
    mockedSystemTime: () => null,
    getRealSystemTime: refuse('getRealSystemTime'),
    now: () => timers.now(),
    setTickMode: refuse('setTimerTickMode'),
    legacy() {
      return this
    },
    madeLegacy() {
      return this
    },
  }
}
