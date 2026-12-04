import type { Behaviour } from './behaviour.ts'

/**
 * Binds a dialect's legacy fake timers to one environment global: what `legacyFakeTimers: true`
 * installs in place of the modern clock. The worker calls it as it makes the file's clock, with the
 * environment's global (whose scheduling globals it reads then, so legacy timers made later, over
 * the modern fakes, still put the real ones back) and the worker's `GlobalsHost` (read when a timer
 * function is made: its mock registry). The function it returns makes the implementation, a
 * `FakeClock` (`@provino/timers`), and the clock reads it as its `legacy` option: called once, the
 * first time legacy timers are asked for.
 * @public
 */
export type LegacyTimersFactory = (env: object, host: object) => () => object

/**
 * The `timers` slice, read by `@provino/timers`.
 * @public
 */
export interface TimersPolicy {
  // research: track-01 L202, track-04 L348
  /**
   * What `useFakeTimers()` fakes when the call names nothing.
   * Jest: `all`. Vitest: `all-but-microtasks`.
   */
  readonly toFakeDefault: 'all' | 'all-but-microtasks'
  // research: track-01 L203, track-04 L349
  /** `runAllTimers` loop limit. Jest: 100000. Vitest: 10000. */
  readonly loopLimit: number
  // research: track-01 L204
  /**
   * Whether `Temporal` is faked: in the default set, and with `setSystemTime` while timers are real.
   * Jest: `true` (its @sinonjs/fake-timers 15.4 fakes it). Vitest: `true`. Recorded:
   * `policy/timers-temporal`, on a Node run with `--harmony-temporal`.
   */
  readonly fakeTemporal: boolean
  // research: track-01 L205
  /** Whether legacy fake timers exist. Jest: `true`. Vitest: `false`. */
  readonly legacyAvailable: boolean
  /**
   * The legacy fake timers `legacyFakeTimers: true` installs, loaded in the worker. `null` with
   * `legacyAvailable` refuses the option (`TIMERS_LEGACY_UNSUPPORTED`). Jest: its legacy
   * implementation. Vitest: `null` (it has none).
   */
  readonly legacy: Behaviour<LegacyTimersFactory> | null
  // research: track-01 L206
  /** Whether fake timers are on for every test by default. Jest: `false`. Vitest: `false`. */
  readonly enableGlobally: boolean
  // research: track-04 L350
  /**
   * Which option names `useFakeTimers` takes: `do-not-fake` (`doNotFake`, `advanceTimers`,
   * `timerLimit`) or `to-fake` (`toFake`, `toNotFake`, `shouldAdvanceTime`). The values name the behaviour, never a runner.
   * Jest: `do-not-fake`. Vitest: `to-fake`.
   */
  readonly optionNames: 'do-not-fake' | 'to-fake'
  // research: track-04 L351 B14 records the values.
  /** Calling a timer API while timers are real. Values are not recorded yet. */
  readonly notFaked: 'warn' | 'throw'
  // research: track-04 L352 B14 records the values.
  /** `setSystemTime` while timers are real. Values are not recorded yet. */
  readonly setSystemTimeWithoutFakes: 'warn-noop' | 'fake-date-only'
  // research: track-04 L353
  /** Whether `advanceTimersToNextTimer(steps)` honours `steps`. Jest: `true`. Vitest: `false`. */
  readonly advanceToNextTimerHonorsSteps: boolean
  // research: track-04 L354
  /**
   * What the timer members of the `jest`/`vi` object return: only the ones that switch timers on or
   * off (`useFakeTimers`, `useRealTimers`, `setTimerTickMode`) hand back the object (`lifecycle`),
   * or every member does, an async one resolving to it (`all`). Recorded: Jest chains three members and Vitest all of them (`mocking/timers-facade`).
   * Jest: `lifecycle`. Vitest: `all`.
   */
  readonly facadeReturns: 'lifecycle' | 'all'
  /**
   * The dialect's words. `notFaked` is the text of the warning (`notFaked: 'warn'`) or the error
   * (`'throw'`) for an advance call made while timers are real. A `{stack}` in it is replaced with
   * the caller's stack frames (Jest's warning ends with `Stack Trace:` and the formatted stack).
   * Jest: its warning. Vitest: its error. Recorded: `mocking/timers-not-faked`.
   */
  readonly messages: {
    readonly notFaked: string
  }
}
