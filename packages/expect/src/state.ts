// Per-test matcher state (T7.2, Track 7 R1). Jest keeps one global `MatcherState`, so
// `expect.assertions(n)` miscounts under `test.concurrent` (spike P4/P5). Here every run of a test
// (each retry attempt of each repeat) gets its own state, found through the current-test lookup,
// so the global `expect` counts each run separately. A run's state is never replaced: a timed-out
// attempt whose body is still running keeps counting into its own. Outside a test (suite hooks, a
// file's top level) the file's state is current, as Jest's one state would be.
import type { CurrentTest, Frame, MatcherState, TestTask } from '@provino/types'
import { freshCounters, hasCounts, moveCounters } from './internal/counters.ts'

/**
 * The built-ins of a file's own realm that `expect` makes its values of.
 * @public
 */
export interface ExpectRealm {
  readonly Error: ErrorConstructor
  readonly Object: ObjectConstructor
}

/**
 * Options for `createStateSource`.
 * @public
 */
export interface StateSourceOptions {
  /** Joins a test's full name into `currentTestName`: the core policy's `nameSeparator`. */
  readonly nameSeparator: string
  /** Whether diffs show every line: `ExpectPolicy.expand` (Jest sets it once, from `--expand`). */
  readonly expand: boolean
  /**
   * `ExpectPolicy.outsideTestCounts`, `'drop'` when left out. Under `'next-test'` the counters
   * made outside a test go to one attempt: in a sequential run the next test to end, as Jest's
   * one state carries them. Under concurrency, the first attempt that asserts, or that ends with
   * none having asserted (Jest shares one state; the declared improvement).
   */
  readonly outsideTestCounts?: 'drop' | 'next-test'
  /**
   * `ExpectPolicy.lateAssertionCounts`, `'drop'` when left out. Under `'running-test'` the source
   * keeps the runs between `begin` and `end`, and `live` reads them.
   */
  readonly lateAssertionCounts?: 'drop' | 'running-test'
  /**
   * The built-ins of the file running now when it runs in a realm of its own (a vm context), else
   * `null`: each state is then an object of that realm (`expect.getState() instanceof Object` there),
   * as a runner that evaluates `expect` in each file's context makes it. Left out where files share
   * the worker's realm.
   */
  readonly realm?: () => Pick<ExpectRealm, 'Object'> | null
}

/**
 * Where the engine finds the matcher state of the code that is running.
 * @public
 */
export interface StateSource {
  /** The running test attempt's state, or the file's when no test is running. */
  current(): MatcherState
  /** The file's state. */
  file(): MatcherState
  /**
   * Starts a file: a fresh file state with `testPath`, and the last file's test states dropped.
   */
  startFile(testPath: string | undefined): void
  /**
   * The state of one run of a test (its attempt and repeat, as `test-attempt-end` reports them),
   * if that run read or counted any. A pure lookup: it moves nothing.
   */
  stateOf(testId: string, run: TestRun): MatcherState | undefined
  /**
   * A run starts (core's `onBeforeTryTask`, before its `beforeEach` hooks). Only
   * `lateAssertionCounts: 'running-test'` keeps it; under `'drop'` it does nothing.
   */
  begin(run: AttemptRun): void
  /**
   * A run ends, after its `onTestFinished` and `onTestFailed` callbacks (core's `onAttemptEnd`):
   * its state, made now if it has none, is marked ended, and the failures held back since `settle`
   * (a soft failure in a callback) are returned for the attempt. Under `'drop'` it does nothing
   * and returns none.
   */
  end(run: AttemptRun): readonly Error[]
  /**
   * Where a count into `state` goes: `state` itself, except under `'running-test'` when `state`
   * is an ended run's or the file's and exactly one run is running, which then takes it; with none
   * running, the file's state. The engine asks it for the counters, the held-back failures and
   * `expect.assertions`/`hasAssertions`, never for the matcher's context.
   */
  live(state: MatcherState): MatcherState
  /**
   * The state the end-of-test check reads: made now when the run made none and (under
   * `outsideTestCounts: 'next-test'`) the file state holds counts to take, else what `stateOf`
   * gives. The end-of-test check calls it once, where Jest's `test_done` reads the counters.
   */
  settle(testId: string, run: TestRun): MatcherState | undefined
}

/**
 * Which run of a test: the retry attempt and the repeat, both from 0.
 * @public
 */
export interface TestRun {
  readonly attempt: number
  readonly repeat: number
}

/**
 * A run of a test as core's attempt listeners hear it (`TryTaskInfo` is one), so the worker
 * registers `source.begin` and `source.end` as they are.
 * @public
 */
export interface AttemptRun extends TestRun {
  readonly test: TestTask
}

/** A run's key among a test's runs: a number, so the per-assertion lookup builds no string. */
const runKey = ({ attempt, repeat }: TestRun): number => repeat * 1_048_576 + attempt

/** A run's key among the runs of a file, for `begin` and `end` (once per attempt each). */
const runId = (testId: string, run: TestRun): string => `${testId}\0${runKey(run)}`

const NO_ERRORS: readonly Error[] = []

/**
 * Builds the state source from the worker's current-test lookup (core's `currentTest`). Typed by
 * `@provino/types`' `CurrentTest`, so the engine never imports core (Track 7 §Per-test state).
 * @public
 */
export function createStateSource(
  currentTest: CurrentTest,
  options: StateSourceOptions,
): StateSource {
  const { nameSeparator, expand, outsideTestCounts = 'drop' } = options
  const carry = outsideTestCounts === 'next-test'
  const late = options.lateAssertionCounts === 'running-test'
  const realmOf = options.realm
  /** `state`, an object of the file's realm when it has one of its own. */
  const rooted = (state: MatcherState): MatcherState => {
    const realm = realmOf?.() ?? null
    if (realm !== null) Object.setPrototypeOf(state, realm.Object.prototype)
    return state
  }
  let fileState = newFileState(expand, undefined)
  /** Each test's runs, by `runKey`. */
  let tests = new Map<string, Map<number, MatcherState>>()
  // The last frame looked up and its state: a test body's assertions share one frame object, and
  // a run's state is never replaced, so this hit needs no invalidation within a file.
  let lastFrame: Frame | undefined
  let lastState = fileState
  // Under `running-test` only: the runs between `begin` and `end` and the states of runs that
  // ended, plus the last `live` answer, which `begin`, `end` and `startFile` forget.
  let running = late ? new Map<string, AttemptRun>() : undefined
  let ended = late ? new WeakSet<MatcherState>() : undefined
  let liveIn: MatcherState | undefined
  let liveOut = fileState

  const addState = (testId: string, run: TestRun, state: MatcherState): MatcherState => {
    let runs = tests.get(testId)
    if (runs === undefined) {
      runs = new Map()
      tests.set(testId, runs)
    }
    runs.set(runKey(run), state)
    return state
  }

  /** The state of one run of `test`, made on first use (taking the carried counters). */
  const stateFor = (test: TestTask, run: TestRun): MatcherState => {
    const found = tests.get(test.id)?.get(runKey(run))
    if (found !== undefined) return found
    const state = rooted(newAttemptState(fileState, test.id, test, nameSeparator))
    if (carry) moveCounters(fileState, state)
    return addState(test.id, run, state)
  }

  /** Where a late count goes: the one run running; none, the file's state; several, its own. */
  const lateTarget = (own: MatcherState, runs: Map<string, AttemptRun>): MatcherState => {
    if (runs.size > 1) return own
    const [only] = runs.values()
    return only === undefined ? fileState : stateFor(only.test, only)
  }

  const live = (state: MatcherState): MatcherState => {
    if (running === undefined || ended === undefined) return state
    if (state === liveIn) return liveOut
    liveIn = state
    liveOut = state === fileState || ended.has(state) ? lateTarget(state, running) : state
    return liveOut
  }

  const settle = (testId: string, run: TestRun): MatcherState | undefined => {
    const found = tests.get(testId)?.get(runKey(run))
    if (found !== undefined || !carry || !hasCounts(fileState)) return found
    // An attempt that made no assertion of its own still ends: it takes what was counted before
    // it, as Jest's `test_done` reads the state whatever the test did (`expect.hasAssertions()`
    // from a `beforeAll` fails it).
    const state = rooted(newAttemptState(fileState, testId, undefined, nameSeparator))
    moveCounters(fileState, state)
    return addState(testId, run, state)
  }

  return {
    current(): MatcherState {
      const frame = currentTest.get()
      if (frame?.test == null) return fileState
      if (frame === lastFrame) return lastState
      const state = stateFor(frame.test, frame)
      lastFrame = frame
      lastState = state
      return state
    },
    file(): MatcherState {
      return fileState
    },
    startFile(testPath: string | undefined): void {
      fileState = rooted(newFileState(expand, testPath))
      tests = new Map()
      lastFrame = undefined
      if (late) {
        running = new Map()
        ended = new WeakSet()
      }
      liveIn = undefined
    },
    begin(run: AttemptRun): void {
      if (running === undefined) return
      running.set(runId(run.test.id, run), run)
      liveIn = undefined
    },
    end(run: AttemptRun): readonly Error[] {
      if (running === undefined || ended === undefined) return NO_ERRORS
      running.delete(runId(run.test.id, run))
      liveIn = undefined
      // A run that asserted nothing gets its state now, so a timer it left that asserts later
      // finds it ended rather than making a fresh one.
      const state =
        tests.get(run.test.id)?.get(runKey(run)) ??
        addState(
          run.test.id,
          run,
          rooted(newAttemptState(fileState, run.test.id, run.test, nameSeparator)),
        )
      ended.add(state)
      if (state.suppressedErrors.length === 0) return NO_ERRORS
      const held = state.suppressedErrors
      state.suppressedErrors = []
      return held
    },
    live,
    stateOf(testId: string, run: TestRun): MatcherState | undefined {
      return tests.get(testId)?.get(runKey(run))
    },
    settle,
  }
}

function newFileState(expand: boolean, testPath: string | undefined): MatcherState {
  return {
    ...freshCounters(),
    expand,
    ...(testPath === undefined ? {} : { testPath }),
  }
}

/**
 * A new attempt starts from the file's state (so `expand`, `testPath` and keys a `beforeAll` set
 * carry over) with fresh counters and its own name. Keys a test sets with `expect.setState` stay
 * in that attempt: Jest's one shared object would carry them to the tests after it (B08 notes).
 */
function newAttemptState(
  fileState: MatcherState,
  testId: string,
  test: TestTask | undefined,
  nameSeparator: string,
): MatcherState {
  const {
    expectedAssertionsNumberError: _number,
    isExpectingAssertionsError: _expecting,
    ...carried
  } = fileState
  return {
    ...carried,
    ...freshCounters(),
    currentTestId: testId,
    ...(test === undefined
      ? {}
      : {
          currentTestName: test.fullName.join(nameSeparator),
          currentTestPath: test.fullName,
          testFailing: test.expectFail,
        }),
  }
}
