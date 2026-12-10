// The Jest dialect's globals (T1.8's globals half; the rest of the `jest` object is T11.10/B13).
// The worker builds them once per worker from its own runtime: core's API, `expect`, and the
// registry of the file running now. Nothing here is module-level state.
import type { RuntimeApi, SuiteApi, TestApi } from '@provino/core'
import type { createExpect } from '@provino/expect'
import {
  createMockFn,
  isMockFunction,
  type Mock,
  type MockRegistry,
  type MockTarget,
  type Replaced,
  replaceProperty,
  type SpiedGetter,
  type SpiedMethod,
  type SpiedSetter,
  type SpyableKeys,
  spyOn,
  type UnknownFunction,
} from '@provino/mock'
import {
  createTimerMembers,
  type FakeClock,
  type FakeTimersConfig,
  type TimerMembers,
} from '@provino/timers'
import type {
  DefaultRetry,
  FileRegistry,
  GlobalsHost,
  MockFactory,
  MockSpec,
  ModuleId,
  TimersPolicy,
} from '@provino/types'
import { installExtractExpectedAssertionsErrors } from './expect-extract.ts'
import {
  assignEnvironmentOptions,
  type FileRealmEnvironment,
  rootInFileRealm,
  rootInWorkerRealm,
} from './realm-values.ts'
import { installJestState, noteTimeout } from './timeout-symbols.ts'
import { fileGlobal, useFileRealm } from './vendor/file-realm.ts'
import { ensureRealmAware } from './vendor/jest-expect/lazy-jest-packages.ts'
import { installWindowTimers } from './window-timers.ts'

/**
 * What `jestGlobals` builds the globals from: `GlobalsHost` with the real types of the
 * objects it declares as `object`. `GlobalsFactory` is bivariant in the host, so `jestGlobals`
 * is still a `GlobalsFactory`; through that type it accepts any host, so the worker must pass
 * the one it declares here.
 * @public
 */
export interface JestGlobalsHost extends GlobalsHost {
  /** Core's global API: `runtime.api`. */
  readonly api: RuntimeApi
  /** The worker's `expect`, from `createExpect`. */
  readonly expect: ReturnType<typeof createExpect>
  /** The mock registry of the file running now (the worker's, under isolation `none`). */
  mocks(): MockRegistry
  /** The fake clock of the file running now, on the environment's global. */
  timers(): FakeClock
  /** The `timers` slice of the policy: what the timer members follow. */
  readonly timersPolicy: TimersPolicy
  /**
   * The file's own global when the worker runs files at the `realm` tier (a vm context, as Jest's
   * test files run in), else `null`: where `jest` reads and writes "the global", and whose
   * built-ins the matchers also accept. Absent on a host with no tiers.
   */
  fileRealm?(): typeof globalThis | null
  /**
   * Hears each `realm` file's global once its environment is set up, before its setup files, with
   * the name and options of that environment: what jest-environment-node, jest-runtime and
   * jest-circus do to a test's context before it runs. Absent on a host with no tiers.
   */
  onFileRealm?(
    listener: (global: typeof globalThis, environment: FileRealmEnvironment) => void,
  ): void
}

/**
 * What `jest.useFakeTimers` takes (Jest's `fakeTimers` config): which globals stay real, whether
 * the clock advances with real time, the loop limit, the start time. `legacyFakeTimers: true`
 * installs Jest's legacy fake timers instead: the timer globals become mock functions.
 * @public
 */
export type JestFakeTimersConfig = Pick<
  FakeTimersConfig,
  'now' | 'doNotFake' | 'advanceTimers' | 'timerLimit' | 'legacyFakeTimers'
>

/**
 * The timer members of `jest` (jest-runtime 30.5.2 `JestGlobals.ts`), over the fake clock of the file
 * running now. `J` is the object a chained call returns: the global `jest`, or a module's.
 * `useFakeTimers`, `useRealTimers` and `setTimerTickMode` return it (`facadeReturns: 'lifecycle'`);
 * the rest return nothing.
 * @public
 */
export interface JestTimerMembers<J> {
  /** Fakes the environment's timers; a second call drops the pending timers first. */
  useFakeTimers(config?: JestFakeTimersConfig): J
  /** Puts the real timers back. */
  useRealTimers(): J
  /** Runs every timer until none is left (at most `timerLimit`). */
  runAllTimers(): void
  runAllTimersAsync(): Promise<void>
  /** Runs the timers that are pending now, and none a callback adds. */
  runOnlyPendingTimers(): void
  runOnlyPendingTimersAsync(): Promise<void>
  /** Moves the clock forward by `msToRun`, firing the timers that fall due. */
  advanceTimersByTime(msToRun: number): void
  advanceTimersByTimeAsync(msToRun: number): Promise<void>
  /** Moves the clock to the next `steps` timers (default one). */
  advanceTimersToNextTimer(steps?: number): void
  advanceTimersToNextTimerAsync(steps?: number): Promise<void>
  /** Moves the clock to the next 16 ms animation frame. */
  advanceTimersToNextFrame(): void
  /** Runs the jobs a faked `process.nextTick` or `queueMicrotask` queued. */
  runAllTicks(): void
  /** Drops every pending timer. */
  clearAllTimers(): void
  /** How many timers are pending. */
  getTimerCount(): number
  /** The fake time while timers are fake, else `Date.now()`. */
  now(): number
  /** Sets the fake time without firing a timer. */
  setSystemTime(now?: number | Date): void
  /** `Date.now()` as it was before any install. */
  getRealSystemTime(): number
  /** How the fake clock moves on its own. */
  setTimerTickMode(mode: { mode: 'manual' | 'nextAsync' } | { mode: 'interval'; delta?: number }): J
  /** Legacy timers only: runs the faked `setImmediate` queue; under the modern timers it throws. */
  runAllImmediates(): void
}

/**
 * What `jest.retryTimes` takes. `logErrorsBeforeRetry` keeps the errors of the attempts that were
 * retried on the result (Jest prints them above the file's result); `waitBeforeRetry` is
 * milliseconds. `entireDescribe` retries the whole describe block being collected, not one test.
 * @public
 */
export interface JestRetryOptions {
  readonly logErrorsBeforeRetry?: boolean
  readonly retryImmediately?: boolean
  readonly waitBeforeRetry?: number
  readonly entireDescribe?: boolean
}

/**
 * The `jest` global, as far as the worker runtime goes: the module registry methods, which act on
 * the registry of the file running when they are called. `isolateModules` and
 * `isolateModulesAsync` refuse to nest or overlap (on one registry), as Jest does. The mock
 * functions (`fn`, `spyOn`, `replaceProperty`, the three `*AllMocks`) act on the mock registry of
 * the file running. `jest.mock` and friends (B13c) are on each module's own `jest`
 * (`JestModuleObject`).
 * @public
 */
export interface JestObject extends JestTimerMembers<JestObject> {
  /** Runs `fn` in an isolated module registry, then returns `jest`. */
  isolateModules(fn: () => void): JestObject
  /** Runs `fn` in an isolated module registry; resolves with nothing when `fn` has settled. */
  isolateModulesAsync(fn: () => Promise<void>): Promise<void>
  /**
   * Forgets every module loaded so far in the file, calls `mockClear` on each mock function that
   * is an enumerable own value of the global, and drops the pending timers of the legacy fake
   * timers (the modern ones keep theirs), then returns `jest`.
   */
  resetModules(): JestObject
  /**
   * Sets the timeout a test or hook with none of its own gets, until this file ends: the tests
   * already declared included (jest-circus reads it when a test runs). `0` leaves the default.
   */
  setTimeout(timeout: number): JestObject
  /**
   * Retries a failed test up to `numRetries` times, after the other tests of its describe unless
   * `retryImmediately` (jest-circus's deferred retries). It sets one value for the whole file, as
   * Jest does: each describe reads it when it starts running, and a later call replaces every
   * option. `entireDescribe` retries the whole describe block it is called in (the file at its top
   * level): its hooks and every test below run again while a test fails; it must be called while
   * the file is collected, and sets no file-wide test retry.
   */
  retryTimes(numRetries: number, options?: JestRetryOptions): JestObject
  /** The run's random seed (`--seed`, else one drawn per run), the same on every call. */
  getSeed(): number
  /** Whether the file's environment has been torn down: true for a callback that outlives its file. */
  isEnvironmentTornDown(): boolean
  /** The argument, typed as mocked (jest-mock's `mocked` is the identity). */
  mocked<T>(item: T): T
  /** A mock function, running `impl` when it has one. */
  fn<T extends MockTarget = UnknownFunction>(impl?: T): Mock<T>
  /** Replaces a method with a spy that calls through. */
  spyOn<T extends object, K extends SpyableKeys<T>>(object: T, key: K): SpiedMethod<Required<T>[K]>
  /** Replaces an accessor's getter with a spy that calls through. */
  spyOn<T extends object, K extends keyof T>(object: T, key: K, access: 'get'): SpiedGetter<T[K]>
  /** Replaces an accessor's setter with a spy that calls through. */
  spyOn<T extends object, K extends keyof T>(object: T, key: K, access: 'set'): SpiedSetter<T[K]>
  /** Whether `value` is a mock function. */
  isMockFunction(value: unknown): value is Mock<UnknownFunction>
  /** Replaces a data property with `value` until `restore()` or `restoreAllMocks()`. */
  replaceProperty<T extends object, K extends keyof T>(
    object: T,
    key: K,
    value: T[K],
  ): Replaced<T[K]>
  /** `mockClear` on every mock, then returns `jest`. */
  clearAllMocks(): JestObject
  /** `mockReset` on every mock, then returns `jest`. */
  resetAllMocks(): JestObject
  /** Restores every spy and replaced property, then returns `jest`. */
  restoreAllMocks(): JestObject
}

/**
 * `jest.mock`'s options: `virtual` lets the module not exist on disk.
 * @public
 */
export interface JestMockOptions {
  readonly virtual?: boolean
}

/**
 * The `jest` each module gets as its own binding (B13c, as jest-runtime's
 * `_createJestObjectFor(from)`): the global's members, plus the module-mock calls, which resolve
 * from the module that makes them. Every chained call returns this module's object.
 * @public
 */
export interface JestModuleObject extends JestObject {
  useFakeTimers(config?: JestFakeTimersConfig): JestModuleObject
  useRealTimers(): JestModuleObject
  setTimerTickMode(
    mode: { mode: 'manual' | 'nextAsync' } | { mode: 'interval'; delta?: number },
  ): JestModuleObject
  /** Mocks `moduleName` for this file, hoisted above the imports: by `factory`, a manual mock, or an automock. */
  mock(moduleName: string, factory?: () => unknown, options?: JestMockOptions): JestModuleObject
  /** `mock`, not hoisted. */
  doMock(moduleName: string, factory?: () => unknown, options?: JestMockOptions): JestModuleObject
  /** The real module from now on (hoisted). */
  unmock(moduleName: string): JestModuleObject
  /** `unmock`, not hoisted. */
  dontMock(moduleName: string): JestModuleObject
  /** Replaces `moduleName` for this file with `moduleExports`, as an explicit mock (jest-runtime `setMock`). */
  setMock(moduleName: string, moduleExports: unknown): JestModuleObject
  /** `unmock`: the module and what it imports are real again (Provino unmocks the module itself). */
  deepUnmock(moduleName: string): JestModuleObject
  /** The real module, whatever is mocked: its own imports still see the mocks. */
  requireActual<T = unknown>(moduleName: string): T
  /** The mocked module, whether or not it is registered: a manual mock, else an automock. */
  requireMock<T = unknown>(moduleName: string): T
  /** An automock of the real module, built now and not registered. */
  createMockFromModule<T = unknown>(moduleName: string): T
  /** Every module the file loads from now on is automocked, unless it is unmocked. */
  enableAutomock(): JestModuleObject
  disableAutomock(): JestModuleObject
  isolateModules(fn: () => void): JestModuleObject
  resetModules(): JestModuleObject
  setTimeout(timeout: number): JestModuleObject
  retryTimes(numRetries: number, options?: JestRetryOptions): JestModuleObject
  /** `enableAutomock`. */
  autoMockOn(): JestModuleObject
  /** `disableAutomock`. */
  autoMockOff(): JestModuleObject
  /**
   * Runs `callback` on every automock built from now on, with the module's resolved path and the
   * mock; what it returns is the mock (each callback gets the one before's result).
   */
  onGenerateMock<T>(callback: (moduleName: string, moduleMock: T) => T): JestModuleObject
  /** `doMock` for a module the file imports natively: the factory is required. */
  unstable_mockModule(
    moduleName: string,
    factory: () => unknown,
    options?: JestMockOptions,
  ): JestModuleObject
  /** `dontMock`, for `unstable_mockModule`. */
  unstable_unmockModule(moduleName: string): JestModuleObject
  clearAllMocks(): JestModuleObject
  resetAllMocks(): JestModuleObject
  restoreAllMocks(): JestModuleObject
}

/**
 * The globals Jest 30.5 injects into a test file, exactly: `jestDialect.globals.names` lists
 * these keys. A type alias, not an interface, so it is a `Readonly<Record<string, unknown>>`
 * like a `GlobalsFactory`'s result.
 * @public
 */
export type JestGlobals = {
  readonly afterAll: RuntimeApi['afterAll']
  readonly afterEach: RuntimeApi['afterEach']
  readonly beforeAll: RuntimeApi['beforeAll']
  readonly beforeEach: RuntimeApi['beforeEach']
  readonly describe: SuiteApi
  readonly expect: ReturnType<typeof createExpect>
  /** `describe.only`. */
  readonly fdescribe: SuiteApi
  /** `it.only`. */
  readonly fit: TestApi
  readonly it: TestApi
  readonly jest: JestObject
  readonly test: TestApi
  /** `describe.skip`. */
  readonly xdescribe: SuiteApi
  /** `it.skip`. */
  readonly xit: TestApi
  /** `test.skip`. */
  readonly xtest: TestApi
}

/** The registries with an isolation running now (see `jestGlobals`). */
type Isolating = WeakSet<FileRegistry>

/** Marks `registry` as isolating, or throws Jest's error when it already is. */
function enterIsolation(
  isolating: Isolating,
  registry: FileRegistry,
  caller: 'isolateModules' | 'isolateModulesAsync',
): void {
  if (isolating.has(registry)) {
    const other = caller === 'isolateModules' ? 'isolateModulesAsync' : 'isolateModules'
    // Jest 30.5.2, packages/jest-runtime/src/internals/ModuleRegistries.ts L125-L134
    // (`enterIsolated`, reached from `Runtime.isolateModules` and `isolateModulesAsync`,
    // src/index.ts L627-L643): copied exactly, a plain `Error` with no `code`, as Jest throws it.
    // Recorded: `policy/jest-object-returns` (the nested call's text).
    throw new Error(`${caller} cannot be nested inside another ${caller} or ${other}.`)
  }
  isolating.add(registry)
}

/** The members the global `jest` and every module's own share; a chained call returns `J`. */
interface SharedMembers<J> extends JestTimerMembers<J> {
  isolateModules(fn: () => void): J
  isolateModulesAsync(fn: () => Promise<void>): Promise<void>
  resetModules(): J
  readonly fn: JestObject['fn']
  readonly spyOn: JestObject['spyOn']
  readonly isMockFunction: JestObject['isMockFunction']
  readonly replaceProperty: JestObject['replaceProperty']
  setTimeout(timeout: number): J
  retryTimes(numRetries: number, options?: JestRetryOptions): J
  getSeed(): number
  isEnvironmentTornDown(): boolean
  mocked<T>(item: T): T
  clearAllMocks(): J
  resetAllMocks(): J
  restoreAllMocks(): J
}

/** The names of `jest`'s timer members that `createTimerMembers` builds (Vitest-only ones left out). */
const TIMER_MEMBER_NAMES = [
  'useFakeTimers',
  'useRealTimers',
  'runAllTimers',
  'runAllTimersAsync',
  'runOnlyPendingTimers',
  'runOnlyPendingTimersAsync',
  'advanceTimersByTime',
  'advanceTimersByTimeAsync',
  'advanceTimersToNextTimer',
  'advanceTimersToNextTimerAsync',
  'advanceTimersToNextFrame',
  'runAllTicks',
  'clearAllTimers',
  'getTimerCount',
  'now',
  'setSystemTime',
  'getRealSystemTime',
  'setTimerTickMode',
] as const satisfies readonly (keyof TimerMembers)[]

/**
 * What `jest.retryTimes(n, options)` sets, read as jest-circus's `_runTestsForDescribeBlockOnce`
 * reads the globals it left: a count and a wait through `Number.parseInt(String(…), 10) || 0`
 * (so `'2'` is 2, `2.9` is 2, and anything that is not a number is 0), the other two by truthiness.
 * A truthy `retryImmediately` is `timing: 'immediate'` and a truthy `logErrorsBeforeRetry` is
 * `keepEarlierErrors: true`; a falsy one sets nothing, and the policy's value stands (Jest's own
 * defaults, `deferred` and dropped, are the Jest dialect's policy).
 */
function jestDefaultRetry(numRetries: number, options: JestRetryOptions | undefined): DefaultRetry {
  return {
    count: Number.parseInt(String(numRetries), 10) || 0,
    delay: Number.parseInt(String(options?.waitBeforeRetry), 10) || 0,
    ...(options?.retryImmediately ? ({ timing: 'immediate' } as const) : {}),
    ...(options?.logErrorsBeforeRetry ? { keepEarlierErrors: true } : {}),
  }
}

/**
 * The four globals jest-runtime 30.5.2 leaves on the environment's global for a file's test retry
 * (`JestGlobals.ts` L295-L301), as they were given. Core takes the retry from `setDefaultRetry`;
 * these are for code outside the runner that reads them: jest-image-snapshot 6.5.2 reads
 * `Symbol.for('RETRY_TIMES')` (`parseInt(..., 10) || 0`) to refuse a retried image with no
 * `customSnapshotIdentifier` and to count a mismatch once (`ecosystem/image-snapshot-retry`).
 * They go on the global a test file's code runs on: the worker's `globalThis` at the `none` and
 * `registry` tiers (the node and jsdom environments and the Jest environment adapter all populate
 * it and hand it back as their `global`, and its restore removes them when the file ends, as it
 * removes any key a file added), the file's own context at the `realm` tier (`fileGlobal`).
 */
function publishRetryGlobals(numRetries: number, options: JestRetryOptions | undefined): void {
  const global = fileGlobal()
  Reflect.set(global, Symbol.for('RETRY_TIMES'), numRetries)
  Reflect.set(global, Symbol.for('LOG_ERRORS_BEFORE_RETRY'), options?.logErrorsBeforeRetry)
  Reflect.set(global, Symbol.for('WAIT_BEFORE_RETRY'), options?.waitBeforeRetry)
  Reflect.set(global, Symbol.for('RETRY_IMMEDIATELY'), options?.retryImmediately)
}

/** `jest`'s timer members over the clock of the file running now. */
function timerMembers<J>(host: JestGlobalsHost, self: () => J): JestTimerMembers<J> {
  const all = createTimerMembers(() => host.timers(), host.timersPolicy, self)
  const members: Record<string, unknown> = {}
  for (const name of TIMER_MEMBER_NAMES) members[name] = all[name]
  // jest-runtime 30.5.2 `JestGlobals.ts` L383-L393 `runAllImmediates`: the legacy timers run their
  // immediates, the modern ones answer with this.
  Object.assign(members, {
    runAllImmediates: (): void => {
      // The dialect's legacy clock is the only one a Jest clock routes to (`jestLegacyTimers`).
      const legacy = host.timers().legacy() as { runAllImmediates(): void } | null
      if (legacy === null) {
        throw new TypeError(
          '`jest.runAllImmediates()` is only available when using legacy fake timers.',
        )
      }
      legacy.runAllImmediates()
    },
  })
  // The members are loosely typed (`TimerMembers`); the interface above is their contract.
  return members as unknown as JestTimerMembers<J>
}

/**
 * jest-mock 30.5.2 `clearMocksOnScope`: `mockClear` on every mock function that is an enumerable own
 * value of `scope` (a mock nested in an object, or on a non-enumerable key, is left alone). The
 * `in` test comes first, as there; it only guards a Proxy, so an own throwing getter still throws,
 * as in Jest. `typeof value.mockClear === 'function'` is needed because `isMockFunction` reads the
 * flag alone, and a forged `Object.assign(() => 1, { _isMockFunction: true })` has no `mockClear`.
 */
function clearMocksOnScope(host: JestGlobalsHost, scope: object): void {
  for (const key of Object.keys(scope)) {
    const value = (scope as Record<string, unknown>)[key]
    if (
      value != null &&
      (typeof value === 'object' || typeof value === 'function') &&
      '_isMockFunction' in value &&
      isMockFunction(host.mockPolicy, value) &&
      typeof value.mockClear === 'function'
    ) {
      value.mockClear()
    }
  }
}

/** The shared members. `self` is the object a chained call returns: the global, or the module's. */
function sharedMembers<J>(
  host: JestGlobalsHost,
  isolating: Isolating,
  self: () => J,
): SharedMembers<J> {
  return {
    ...timerMembers(host, self),
    isolateModules(fn) {
      const registry = host.registry()
      enterIsolation(isolating, registry, 'isolateModules')
      try {
        registry.isolateModules(fn)
      } finally {
        isolating.delete(registry)
      }
      // jest-runtime 30.5.2 `JestGlobals.ts` L267-L270 returns `jestObject` (recorded: `policy/jest-object-returns`)
      return self()
    },
    async isolateModulesAsync(fn) {
      const registry = host.registry()
      enterIsolation(isolating, registry, 'isolateModulesAsync')
      try {
        // jest-runtime 30.5.2 `JestGlobals.ts` L271 hands back the runtime's `Promise<void>` (recorded: `policy/jest-object-returns`)
        await registry.isolateModulesAsync(fn)
      } finally {
        isolating.delete(registry)
      }
    },
    resetModules() {
      host.registry().resetModules()
      // jest-runtime 30.5.2 `index.js` `resetModules`: after the registries, `clearMocksOnScope(global)`,
      // then the legacy fake timers' `clearAllTimers()` (recorded: `facade/reset-modules-*`).
      clearMocksOnScope(host, fileGlobal())
      host.timers().madeLegacy()?.clearAll()
      // jest-runtime 30.5.2 `JestGlobals.ts` L263-L266 returns `jestObject` (recorded: `policy/jest-object-returns`)
      return self()
    },
    fn<T extends MockTarget = UnknownFunction>(impl?: T): Mock<T> {
      return createMockFn<T>(
        host.mockPolicy,
        host.mocks(),
        // Jest treats every falsy value as no implementation (jest-mock `index.ts` L1233-L1241).
        impl ? { impl } : undefined,
      )
    },
    // The engine's overloads take the access kind last; one signature serves all three.
    spyOn: ((object: object, key: PropertyKey, access?: 'get' | 'set'): unknown =>
      (spyOn as (...args: readonly unknown[]) => unknown)(
        host.mockPolicy,
        host.mocks(),
        object,
        key,
        access,
      )) as JestObject['spyOn'],
    isMockFunction(value: unknown): value is Mock<UnknownFunction> {
      return isMockFunction(host.mockPolicy, value)
    },
    replaceProperty<T extends object, K extends keyof T>(
      object: T,
      key: K,
      value: T[K],
    ): Replaced<T[K]> {
      return replaceProperty(host.mockPolicy, host.mocks(), object, key, value)
    },
    setTimeout(timeout) {
      // jest-runtime's own write, before it reaches circus: the registered symbol a library reads.
      noteTimeout(host, timeout)
      // Jest's own reading of the number: `0` and `NaN` give none, so the config's stays; a
      // negative number is a timer of -1 ms, which fires at once, as a 1 ms deadline does (its
      // message names 1 ms, not the negative value).
      host.setDefaultTimeout(
        Number.isFinite(timeout) && timeout !== 0 ? Math.max(timeout, 1) : undefined,
      )
      return self()
    },
    retryTimes(numRetries, options) {
      // Describe-level retry (30.5's `entireDescribe`, `JestGlobals.ts` L284-L294) reruns the
      // block being collected, hooks and every test, and touches none of the file's test retries.
      // The count is read as circus's `run.ts` reads it (`parseInt(String(…)) || 0`).
      if (options?.entireDescribe) {
        const result = host.setDescribeRetry({
          numRetries: Number.parseInt(String(numRetries), 10) || 0,
          logErrorsBeforeRetry: options.logErrorsBeforeRetry,
          waitBeforeRetry: Number(options.waitBeforeRetry ?? 0) || 0,
          todoEachAttempt: true,
        })
        // jestAdapterInit.ts L111-L121: `state.hasStarted`.
        if (result === 'started') {
          throw new Error(
            'Cannot set retry options after tests have started running. Retry options must be set synchronously.',
          )
        }
        return self()
      }
      host.setDefaultRetry(jestDefaultRetry(numRetries, options))
      publishRetryGlobals(numRetries, options)
      return self()
    },
    getSeed: () => host.seed,
    isEnvironmentTornDown: () => host.environmentTornDown(),
    mocked: <T>(item: T): T => item,
    clearAllMocks() {
      host.mocks().clearAll()
      return self()
    },
    resetAllMocks() {
      host.mocks().resetAll()
      return self()
    },
    restoreAllMocks() {
      host.mocks().restoreAll()
      return self()
    },
  }
}

/** What `jest.mock(name, factory)` registers: the factory, or an automock (a manual mock first). */
function specFor(factory: unknown): MockSpec {
  return typeof factory === 'function'
    ? { kind: 'factory', factory: factory as MockFactory }
    : { kind: 'automock', spy: false }
}

/**
 * The `jest` of the module at `from`. Registrations go through the file registry
 * (`registerMock`), so the loader knows what is mocked; `requireMock`, `createMockFromModule` and
 * automock-all act on the file's module-mock registry. Each reads `host` when it is called.
 */
function moduleJest(host: JestGlobalsHost, isolating: Isolating, from: string): JestModuleObject {
  const parent = from as ModuleId
  const register = (
    name: string,
    factory: unknown,
    options: JestMockOptions | undefined,
    hoisted: boolean,
  ): JestModuleObject => {
    host.registry().registerMock(name, parent, specFor(factory), {
      ...(options?.virtual === true ? { virtual: true } : {}),
      hoisted,
    })
    return jest
  }
  const unregister = (name: string): JestModuleObject => {
    host.registry().unregisterMock(name, parent)
    return jest
  }
  const setAutomock = (on: boolean): JestModuleObject => {
    host.moduleMocks().setAutomock(on)
    return jest
  }
  // Jest's own object lists its keys alphabetically (recorded: `mocking/api-surface`), so this one does too.
  const jest: JestModuleObject = withSortedKeys({
    ...sharedMembers<JestModuleObject>(host, isolating, () => jest),
    mock: (name, factory, options) => register(name, factory, options, true),
    doMock: (name, factory, options) => register(name, factory, options, false),
    unmock: unregister,
    // Jest's non-hoisted unmock is `dontMock`; there is no `doUnmock` (mod-unmock, B13b).
    dontMock: unregister,
    setMock: (name, moduleExports) => register(name, () => moduleExports, undefined, false),
    deepUnmock(name) {
      // jest-runtime `deepUnmock`: unmocked, and so is everything it imports under automock-all.
      host.registry().registerMock(name, parent, { kind: 'unmock', deep: true }, { hoisted: true })
      return jest
    },
    autoMockOn: () => setAutomock(true),
    autoMockOff: () => setAutomock(false),
    onGenerateMock<T>(callback: (moduleName: string, moduleMock: T) => T) {
      host
        .moduleMocks()
        .onGenerateMock(callback as (moduleId: string, moduleMock: unknown) => unknown)
      return jest
    },
    unstable_mockModule: (name, factory, options) => {
      // jest-runtime `unstable_mockModule`: the factory is required.
      if (typeof factory !== 'function') {
        throw new TypeError('`unstable_mockModule` must be passed a mock factory')
      }
      return register(name, factory, options, false)
    },
    unstable_unmockModule: unregister,
    requireActual: <T>(name: string): T => host.registry().requireActual<T>(name, parent),
    requireMock: <T>(name: string): T => host.moduleMocks().mockFor(name, from) as T,
    createMockFromModule: <T>(name: string): T =>
      host.moduleMocks().createMockFromModule(name, from) as T,
    enableAutomock: () => setAutomock(true),
    disableAutomock: () => setAutomock(false),
  })
  return jest
}

/** `value` with its own keys in code-unit order, as Jest's `jest` object lists them. */
function withSortedKeys<T extends object>(value: T): T {
  const keys = Object.keys(value).sort()
  return Object.fromEntries(keys.map((key) => [key, Reflect.get(value, key)])) as T
}

/**
 * Builds Jest 30.5's injected globals. `describe`, `it`, `test` and the four hooks are core's;
 * the `f` and `x` forms are core's `only` and `skip` modifiers; `expect` is the worker's. Each
 * call returns new objects, and the worker installs them on the environment's global.
 *
 * The `jest` object has `isolateModules`, `isolateModulesAsync` and `resetModules` (each reads
 * `host.registry()` when it is called, because every file has its own registry; `resetModules`
 * also reads `host.mockPolicy` to recognise the mock functions it clears on the global, and
 * `host.timers()` for the legacy clock), and the mock
 * functions `fn`, `spyOn`, `isMockFunction`, `replaceProperty`, `clearAllMocks`, `resetAllMocks`
 * and `restoreAllMocks` (each reads `host.mocks()` and `host.mockPolicy` when it is called).
 * Nothing else: the module-mock calls are on each module's own `jest` (`jestModuleScope`), which
 * knows its caller.
 * @public
 */
export function jestGlobals(host: JestGlobalsHost): JestGlobals {
  const known = globalsByHost.get(host)
  if (known !== undefined) return known
  const built = buildGlobals(host)
  globalsByHost.set(host, built)
  return built
}

/**
 * One set per host: the worker's injected globals and `@jest/globals` (which `jestModuleScope`
 * serves, with `injectGlobals: false` too) are the same objects, as in jest-runtime.
 */
const globalsByHost = new WeakMap<JestGlobalsHost, JestGlobals>()

function buildGlobals(host: JestGlobalsHost): JestGlobals {
  const { api, expect } = host
  // A host that never ran `jestModuleScope` (the harness's corpora) gets it here; the worker's boot
  // has set it already, before the registry snapshot.
  installExtractExpectedAssertionsErrors(expect)
  // The registries with an isolation running now. Jest keeps this on each file's module registries
  // (one set per file's runtime); a `FileRegistry` is the same scope here, so a `WeakSet` keyed by
  // it is the same record without a module-level one: every `jestGlobals` call (one per worker)
  // has its own, a file's registry can be collected with it, and one that never finishes (a hung
  // test) blocks only itself.
  const isolating: Isolating = new WeakSet()
  const jest: JestObject = sharedMembers<JestObject>(host, isolating, () => jest)
  // A runner that applies no timeout a call names (`core.timeouts.perCall: 'ignore'`, the light
  // runner's) offers no `jest.setTimeout`: jest-light-runner 0.8.2's global `jest` has none
  // (`cli/light-runner-explicit-timeout`), so a call is a TypeError there and here.
  if (host.perCallTimeouts === 'ignore') Reflect.deleteProperty(jest, 'setTimeout')
  return {
    afterAll: api.afterAll,
    afterEach: api.afterEach,
    beforeAll: api.beforeAll,
    beforeEach: api.beforeEach,
    describe: api.describe,
    expect,
    fdescribe: api.describe.only,
    fit: api.it.only,
    it: api.it,
    jest,
    test: api.test,
    xdescribe: api.describe.skip,
    xit: api.it.skip,
    xtest: api.test.skip,
  }
}

/** What `require('expect')` is: `expect`'s own exports (`expect`, `default`). */
function expectModule(expect: JestGlobals['expect']): Readonly<Record<string, unknown>> {
  return { __esModule: true, expect, default: expect }
}

/**
 * The Jest dialect's per-module bindings (`jestDialect.moduleScope`, a `ModuleScopeFactory`): the
 * loader calls the function this returns for each module whose source names `jest`, and that
 * module's wrapper gets its own `jest`, as jest-runtime's `_createJestObjectFor(from)` gives each
 * module one. Called once per worker; the objects read `host` when they are called, so a module
 * shared under isolation `none` acts on the file running now.
 * @public
 */
export function jestModuleScope(
  host: JestGlobalsHost,
): (from: string) => Readonly<Record<string, unknown>> {
  // The worker's boot (the one call of the Jest dialect's runtime before any file loads, whatever
  // the project's environment): the timer wrappers go on the global now, so a package a node file
  // loads first captures them too; a window file's timers are then told apart by the modules its
  // registry evaluated (`window-timers.ts`).
  installWindowTimers(globalThis, { fileModules: () => host.registry().loadedModules() })
  // `expect.extractExpectedAssertionsErrors` is on the `expect` the globals and `@jest/expect`
  // share; set now, before the worker's registry snapshot, so a file's restore keeps it.
  installExtractExpectedAssertionsErrors(host.expect)
  // The file's realm (`./vendor/file-realm.ts`): what the matchers check a value's built-ins against,
  // and where `jest` finds the global, at the `realm` tier.
  useFileRealm(host)
  // circus's state on the global, as `jestAdapterInit` leaves it for each file (a runner with no
  // per-call timeouts, jest-light-runner, has no circus).
  const circus = host.perCallTimeouts !== 'ignore'
  if (circus) installJestState(host)
  // At the `realm` tier each file's global is a context of its own, which the two lines above never
  // reach: what jest-runtime and jest-circus do to a test's context before the file runs is done
  // there. jest-runtime 30.5.2's constructor ends with `this.resetModules()` (`build/index.js`
  // L4911), whose `clearMocksOnScope(this._environment.global)` (L5161) reads every enumerable own
  // key of the global (jest-mock 30.5.2 `build/index.js` L856-L857): each lazy getter
  // jest-environment-node put there for a Node global (`crypto`, `fetch`, `navigator`,
  // `structuredClone`, the timers) becomes a data property before the test reads it
  // (`realm/node-context-globals`).
  // jest-runtime evaluates `expect` and jest-circus's globals in the context too: they take its
  // built-ins (`./realm-values.ts`, `realm/expect-values`).
  // A worker that ran at another tier, or another worker in this process that ran at this one, may
  // have left what an earlier realm file re-rooted: this worker starts from its own prototypes.
  rootInWorkerRealm()
  const rootGlobals = rootInFileRealm(() => jestGlobals(host))
  host.onFileRealm?.((global, environment) => {
    // jest-environment-node's constructor puts the project's `testEnvironmentOptions` on the context
    // first (`realm/node-environment-options`); Provino's built-in `node` environment knows none.
    assignEnvironmentOptions(global, environment)
    // jest-matcher-utils and jest-diff run in the test's context in Jest (`./vendor/file-realm.ts`).
    ensureRealmAware()
    if (circus) installJestState(host, global)
    clearMocksOnScope(host, global)
    rootGlobals(global)
  })
  // One record of isolating registries for every module's `jest`, apart from the global's: the
  // file's module-mock registry refuses a nested isolation between the two (`nested-isolation`).
  const isolating: Isolating = new WeakSet()
  // jest-runtime keeps one `jest` object per module (`jestObjectCaches`): the `jest` a module's
  // wrapper binds and the one `@jest/globals` hands it are the same object.
  const objects = new Map<string, JestModuleObject>()
  return (from) => {
    let jest = objects.get(from)
    if (jest === undefined) {
      jest = moduleJest(host, isolating, from)
      objects.set(from, jest)
    }
    // Lazy and not enumerable: a module that names none builds nothing, and the keys of the
    // result stay the binding names (`jestDialect.moduleScope.names`).
    const scope: Record<string, unknown> = { jest }
    const served = (name: string, get: () => unknown): void => {
      Object.defineProperty(scope, name, { get, enumerable: false })
    }
    // jest-runtime `cjsGlobals(from)`: the injected globals, with this module's own `jest`.
    served('@jest/globals', () => ({ ...jestGlobals(host), jest }))
    // U9: `expect` and `@jest/expect` are the runner's own, never a second copy from the project.
    served('expect', () => expectModule(jestGlobals(host).expect))
    served('@jest/expect', () => ({ jestExpect: jestGlobals(host).expect }))
    return scope
  }
}
