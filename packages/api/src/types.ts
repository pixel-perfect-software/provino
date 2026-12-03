// The native API's types: what the served `provino` module and `globals: true` hold, typed by the
// engines they come from, and the host the worker builds them over.
import type { FixtureTestApi, RuntimeApi, SuiteApi } from '@provino/core'
import type {
  Mock,
  Mocked,
  MockRegistry,
  MockTarget,
  Replaced,
  SpiedGetter,
  SpiedMethod,
  SpiedSetter,
  SpyableKeys,
  UnknownFunction,
} from '@provino/mock'
import type { FakeClock, FakeTimersConfig, SystemTime, TimerTickMode } from '@provino/timers'
import type { ExpectStatic, GlobalsHost } from '@provino/types'
import type { ProvinoModuleMockName } from './module-mocks.ts'

/**
 * What `provinoModuleScope` and `provinoGlobals` build from: `GlobalsHost` with the real types of
 * the objects it declares as `object` (the worker's `RuntimeGlobalsHost` is one).
 * @public
 */
export interface ApiHost extends GlobalsHost {
  /** Core's global API: `runtime.api`. */
  readonly api: RuntimeApi
  /** The worker's `expect`, from `createExpect`. */
  readonly expect: ProvinoExpect
  /** The mock registry of the file running now (the worker's, under isolation `none`). */
  mocks(): MockRegistry
  /** The fake clock of the file running now, on the environment's global. */
  timers(): FakeClock
}

/**
 * `spyOn`: replaces a method, or an accessor's getter or setter, with a spy that calls through,
 * registered with the file running now so `mocks.restoreAll()` puts it back.
 * @public
 */
export interface ProvinoSpyOn {
  /** Spies on a method of `object`. */
  <T extends object, K extends SpyableKeys<T>>(object: T, key: K): SpiedMethod<Required<T>[K]>
  /** Spies on the getter of an accessor property. */
  <T extends object, K extends keyof T>(object: T, key: K, access: 'get'): SpiedGetter<T[K]>
  /** Spies on the setter of an accessor property. */
  <T extends object, K extends keyof T>(object: T, key: K, access: 'set'): SpiedSetter<T[K]>
}

/**
 * The mock registry of the file running now, as a test sees it.
 * @public
 */
export interface ProvinoMocks {
  /** Forgets every mock's calls and results; implementations stay. */
  clearAll(): void
  /** `clearAll`, and every mock's implementation goes too. */
  resetAll(): void
  /** Puts back every property `spyOn` and `replaceProperty` replaced. */
  restoreAll(): void
}

/**
 * The fake clock of the file running now (`@provino/timers`). Each member that changes the clock
 * returns this object (the neutral `facadeReturns: 'all'`); a question returns its answer.
 * @public
 */
export interface ProvinoTimers {
  /** Replaces the real timers with a fake clock, for this file until `useRealTimers`. */
  useFakeTimers(config?: FakeTimersConfig): ProvinoTimers
  /** Puts the real timers back. */
  useRealTimers(): ProvinoTimers
  /** Whether the fake clock is installed. */
  isFakeTimers(): boolean
  /** Runs every pending timer, and any timer they schedule, until none is left. */
  runAllTimers(): ProvinoTimers
  /** Like `runAllTimers`, and lets promise callbacks run between timers. */
  runAllTimersAsync(): Promise<ProvinoTimers>
  /** Runs the timers pending now, not those they schedule. */
  runOnlyPendingTimers(): ProvinoTimers
  /** Like `runOnlyPendingTimers`, and lets promise callbacks run between timers. */
  runOnlyPendingTimersAsync(): Promise<ProvinoTimers>
  /** Moves the clock forward by `ms` milliseconds, running the timers that come due. */
  advanceTimersByTime(ms: number): ProvinoTimers
  /** Like `advanceTimersByTime`, and lets promise callbacks run between timers. */
  advanceTimersByTimeAsync(ms: number): Promise<ProvinoTimers>
  /** Moves the clock to the next timer and runs it. `steps` repeats that where the dialect honours it (`advanceToNextTimerHonorsSteps`). */
  advanceTimersToNextTimer(steps?: number): ProvinoTimers
  /** Like `advanceTimersToNextTimer`, and lets promise callbacks run between timers. */
  advanceTimersToNextTimerAsync(steps?: number): Promise<ProvinoTimers>
  /** Moves the clock to the next animation frame and runs its callbacks. */
  advanceTimersToNextFrame(): ProvinoTimers
  /** Runs what was queued with `process.nextTick` or `queueMicrotask`, while one of them is faked. */
  runAllTicks(): ProvinoTimers
  /** Cancels every pending timer. */
  clearAllTimers(): ProvinoTimers
  /** How many timers are pending. */
  getTimerCount(): number
  /** Sets the date the clock reports without running any timer. */
  setSystemTime(time?: SystemTime | string): ProvinoTimers
  /** The real current time in milliseconds, whatever the fake clock says. */
  getRealSystemTime(): number
  /** The fake clock's date, or `null` when timers are real. Where the dialect allows `setSystemTime` without fake timers (`setSystemTimeWithoutFakes`), it returns that date instead. */
  getMockedSystemTime(): Date | null
  /** Sets how the clock moves: see `TimerTickMode`. */
  setTimerTickMode(mode: TimerTickMode): ProvinoTimers
  /** The clock's current time in milliseconds. */
  now(): number
}

/**
 * A module mock's factory (`mock(specifier, factory)`): the module's exports as an object (`default`
 * for a default export), or a Promise of them. It is given `importOriginal`, which loads the real
 * module. An export the object lacks throws when it is read (the neutral `missingFactoryExport`).
 * @public
 */
export type ProvinoMockFactory<T extends object = Record<string, unknown>> = (
  importOriginal: () => Promise<T>,
) => Partial<T> | Promise<Partial<T>>

/**
 * `mock`: replaces the module `specifier` names (resolved from the module that calls it) with the
 * factory's exports, or with an automock of the real module when there is no factory. Imported from
 * `provino`, a top-level call is hoisted above the file's imports.
 * @public
 */
export type ProvinoMock = <T extends object = Record<string, unknown>>(
  specifier: string,
  factory?: ProvinoMockFactory<T>,
) => void

/**
 * `expect`: called with a value, it returns the matchers; it also holds `extend`, the asymmetric
 * matchers (`expect.any`, `expect.objectContaining` …) and the assertion counters. Named so a
 * helper can be typed against it.
 * @public
 */
export type ProvinoExpect = ExpectStatic

/**
 * Provino's native test API (D185): what `import { … } from 'provino'` binds in a project with no
 * dialect, built once per worker. The lazy variables are `provino`'s too, but read their own slot.
 * A type alias, not an interface, so it is a `GlobalsFactory`'s record.
 * @public
 */
export type ProvinoApi = {
  readonly describe: SuiteApi
  readonly suite: SuiteApi
  /** With `extend` and `override`: the neutral policy exposes fixtures (`extendApi: 'expose'`). */
  readonly it: FixtureTestApi
  readonly test: FixtureTestApi
  readonly beforeAll: RuntimeApi['beforeAll']
  readonly afterAll: RuntimeApi['afterAll']
  readonly beforeEach: RuntimeApi['beforeEach']
  readonly afterEach: RuntimeApi['afterEach']
  readonly aroundEach: RuntimeApi['aroundEach']
  readonly aroundAll: RuntimeApi['aroundAll']
  readonly onTestFinished: RuntimeApi['onTestFinished']
  readonly onTestFailed: RuntimeApi['onTestFailed']
  /** The worker's `expect`, with its matchers, `extend` and asymmetric matchers. */
  readonly expect: ProvinoExpect
  /** A mock function, running `impl` when it has one. */
  readonly fn: <T extends MockTarget = UnknownFunction>(impl?: T) => Mock<T>
  readonly spyOn: ProvinoSpyOn
  /** Replaces a plain value property until `restore` or `mocks.restoreAll()`. */
  readonly replaceProperty: <T extends object, K extends keyof T>(
    object: T,
    key: K,
    value: T[K],
  ) => Replaced<T[K]>
  /**
   * Stands `value` in for the global `name` (even one that is missing or an accessor, like
   * `location` or `navigator` in Node) until `unstubAllGlobals()` or the end of the test.
   */
  readonly stubGlobal: (name: PropertyKey, value: unknown) => void
  /**
   * Sets the environment variable `name` to `value` (`undefined` deletes it) until
   * `unstubAllEnvs()` or the end of the test.
   */
  readonly stubEnv: (name: string, value: string | undefined) => void
  /** Puts back every global `stubGlobal` stood in for. */
  readonly unstubAllGlobals: () => void
  /** Puts back every environment variable `stubEnv` changed. */
  readonly unstubAllEnvs: () => void
  readonly isMockFunction: (value: unknown) => value is Mock<UnknownFunction>
  readonly mocks: ProvinoMocks
  readonly timers: ProvinoTimers
  /** Mocks a module for the file running now (hoisted when imported from `provino`). */
  readonly mock: ProvinoMock
  /** Takes `specifier`'s module mock away again: it loads the real module (hoisted like `mock`). */
  readonly unmock: (specifier: string) => void
  /** The real module `specifier` names, past any mock of it (its own imports still decide). */
  readonly importActual: <T extends object = Record<string, unknown>>(
    specifier: string,
  ) => Promise<T>
  /**
   * The real module `specifier` names, past any mock of it, loaded synchronously with `require`
   * semantics: a graph with top-level await throws `ERR_REQUIRE_ASYNC_MODULE`. Use `importActual`
   * for that.
   */
  readonly requireActual: <T extends object = Record<string, unknown>>(specifier: string) => T
  /**
   * `value`, typed with the mock methods of `Mocked`: for a function or object a mock stands
   * behind. It does nothing at run time.
   */
  readonly mocked: <T>(value: T) => Mocked<T>
  /**
   * Forgets every module instance of the file running now, so the next import or `require`
   * evaluates the module again (a module-level memo starts fresh). Mock registrations stay. Under
   * isolation `none` the instances are the worker's, so every later file in it loads afresh too.
   */
  readonly resetModules: () => void
  /**
   * Runs `fn` with a fresh module registry and module-mock overlay, and returns what it returns:
   * what `fn` loads is its own, and is gone after it. A `mock` at the top of `fn`'s body is
   * hoisted to the top of it. Nested inside another isolation, it throws.
   */
  readonly isolateModules: <R>(fn: () => R) => R
  /** `isolateModules` for an async `fn`: the isolation lasts until its Promise settles. */
  readonly isolateModulesAsync: <R>(fn: () => Promise<R>) => Promise<R>
}

/**
 * What `globals: true` installs: `ProvinoApi` without the module-mock names (a global `mock` would
 * not be hoisted, so it would run after the imports it means to replace).
 * @public
 */
export type ProvinoGlobalsApi = Omit<ProvinoApi, ProvinoModuleMockName>
