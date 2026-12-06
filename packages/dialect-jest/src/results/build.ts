// Pure builders (D103): what one file's events say, as Jest's `AssertionResult` and `TestResult`.
// The semantics are `jest-circus` 30.5.2's: `parseSingleTestResult` (utils.ts L507-L539),
// `makeSingleTestResult` (L342-L390) and `runAndTransformResultsToJestFormat`
// (jestAdapterInit.ts L286-L340), plus `jest-runner`'s `skipped` flag (runTest.ts).

import type {
  FileInfo,
  FileResult,
  SerializedError,
  SnapshotRunSummary,
  SuiteTask,
  TaskId,
  TaskNode,
  TaskResult,
  TestTask,
} from '@provino/types'
import { hideProvinoFrames } from './failure-message.ts'
import {
  buildFailureTestResult,
  createEmptyTestResult,
  makeCollectedTestResult,
} from './helpers.ts'
import type { AggregatedResult, AssertionResult, Status, TestResult } from './types.ts'

/**
 * One test's events, as the collector keeps them.
 * @public
 */
export interface TestRecord {
  readonly task: TestTask
  /** The `task:end` result; absent for a test that never ended (a crashed worker). */
  readonly result: TaskResult | undefined
  /** The coordinator's clock (ms since the epoch) when the test started. */
  readonly startedAt: number | null
}

/**
 * One file's events, as the collector keeps them.
 * @public
 */
export interface FileEvents {
  readonly info: FileInfo
  /** The file's absolute path. */
  readonly testFilePath: string
  /** The file's tree (`file:collected`), or `undefined` when it never got that far. */
  readonly tree: readonly TaskNode[] | undefined
  /** The file never loaded (`file-collect-end`'s `loadFailed`): its import threw, say. */
  readonly loadFailed?: true
  /**
   * The worker's runner failed the file after it ran (an unhandled error with the origin
   * `runner`: the environment's teardown threw, say). Jest's `runTest` rejects then, so the
   * scheduler's no-tests check never runs and the error is the file's.
   */
  readonly runnerFailed?: true
  readonly records: ReadonlyMap<TaskId, TestRecord>
  /**
   * The order each suite's children ran in, for the suites a randomized run shuffled
   * (`TaskResult.childOrder` of their end events); the file's own is `result.childOrder`.
   */
  readonly orders?: ReadonlyMap<TaskId, readonly TaskId[]>
  readonly result: FileResult
  /** Errors a worker reported for the file outside any test. */
  readonly unhandled: readonly SerializedError[]
  /** The coordinator's clock when the file started and ended. */
  readonly startedAt: number
  readonly endedAt: number
}

/**
 * What the build reads of the run's settings.
 * @public
 */
export interface BuildOptions {
  /** `testLocationInResults`: whether each test's location is reported. */
  readonly locations: boolean
  readonly displayName: TestResult['displayName']
  /** `slowTestThreshold`, in seconds (Jest's default 5). */
  readonly slowTestThreshold?: number
  /**
   * The run only collected (`--collectTests`): each test is reported as
   * `collectTestsWithoutRunning` (jestAdapterInit.ts L174-L252) does, with no duration, location,
   * start or invocation, and `makeCollectedTestResult` builds the file's result.
   */
  readonly collectOnly?: boolean
  /**
   * The policy's `report.skippedSuite`: `one-result` reports a suite skipped by its own modifier
   * as one pending result under its own name, never its tests (jest-light-runner's results).
   */
  readonly skippedSuite?: 'each-test' | 'one-result'
}

/**
 * `flattenErrorStack` (jest-message-util 30.5.2, index.ts L504-L551) over a serialized error: the
 * stack (or the message when it has none, or is missing the message), then each `cause` that is a string or an error (any other value prints nothing) and each
 * of an aggregate's `errors` as `\n\n[cause]: …` and `\n\n[errors]: …`.
 * @public
 */
export function flattenSerializedError(error: SerializedError): string {
  return flatten(error, new Set())
}

function flatten(error: SerializedError, seen: Set<SerializedError>): string {
  const { message, stack } = error
  let flattened: string
  if (typeof stack === 'string' && stack !== '') {
    // Some errors don't embed the message in the stack; prepend it so it isn't lost.
    flattened =
      message && !stack.includes(message) ? message + stack.replace(/^Error:?\s*\n/, '\n') : stack
  } else {
    flattened = message
  }
  seen.add(error)
  // A cause is followed only when it is a string or an error (`isErrorOrStackWithCause`): null, a
  // number or a plain object prints nothing, at any depth of the chain.
  if (error.cause !== undefined && error.cause.valueKind !== 'other') {
    flattened += `\n\n[cause]: ${seen.has(error.cause) ? '[Circular cause]' : flatten(error.cause, seen)}`
  }
  for (const nested of error.errors ?? []) {
    flattened += `\n\n[errors]: ${seen.has(nested) ? '[Circular errors]' : flatten(nested, seen)}`
  }
  seen.delete(error)
  return flattened
}

/** The status Jest reports for a test that ended in `state` (utils.ts L507-L516). */
function statusOf(state: TaskResult['state']): Status {
  switch (state) {
    case 'skip':
      return 'pending'
    case 'todo':
      return 'todo'
    case 'fail':
    case 'running':
      return 'failed'
    case 'pass':
    case 'queued':
      // `queued` is what a collect-only pass says of a test a run would start.
      return 'passed'
    default:
      return state satisfies never
  }
}

/**
 * One test's result. A test that never ended is `failed` with no message (its file's error says
 * why). Jest counts a skipped test's invocations as 1 (`cli/json-vscode-contract`), so does this.
 * @public
 */
export function toAssertionResult(record: TestRecord, options: BuildOptions): AssertionResult {
  const { task, result } = record
  const status = result === undefined ? 'failed' : statusOf(result.state)
  const errors = result?.errors ?? []
  const { location } = task
  const title = task.fullName.at(-1) ?? task.name
  const ran = status === 'passed' || status === 'failed'
  if (options.collectOnly === true) {
    return {
      ancestorTitles: task.fullName.slice(0, -1),
      duration: null,
      failing: task.expectFail,
      failureDetails: [],
      failureMessages: [],
      fullName: task.fullName.join(' '),
      invocations: 0,
      location: null,
      numPassingAsserts: 0,
      retryReasons: [],
      startAt: null,
      status,
      title,
      ...(result?.state === 'queued' ? { wouldRun: true as const } : {}),
    }
  }
  return {
    ancestorTitles: task.fullName.slice(0, -1),
    duration: ran && result !== undefined ? Math.round(result.durationMs) : null,
    failing: task.expectFail,
    failureDetails: errors.map(failureDetailOf),
    failureMessages: errors.map(flattenSerializedError),
    fullName: task.fullName.join(' '),
    invocations: Math.max(1, result?.attempts ?? 0),
    location:
      options.locations && location !== null
        ? { column: location.column, line: location.line }
        : null,
    numPassingAsserts: result?.passingAssertions ?? 0,
    retryMessages: [],
    // Core keeps the earlier attempts' errors only when the policy asks (Jest's
    // `logErrorsBeforeRetry`, circus `eventHandler.ts` `test_retry`), so `retryErrors` is empty
    // otherwise: a retry on its own fills neither `retryReasons` nor `retryMessages`.
    retryReasons: (result?.retryErrors ?? []).map(flattenSerializedError),
    startAt: record.startedAt,
    status,
    title,
  }
}

/**
 * The tests of a tree in declaration order (depth first), each with what the events said of it.
 * The assertions of `toTestResult` are in this order. A suite a randomized run shuffled lists its
 * children as it ran them (`orders`, by suite id; the file's under its own id), as jest-circus's
 * results walk the block's shuffled `children`.
 * @public
 */
export function testsInOrder(
  tree: readonly TaskNode[],
  records: ReadonlyMap<TaskId, TestRecord>,
  orders: ReadonlyMap<TaskId, readonly TaskId[]> = new Map(),
  skippedSuite: BuildOptions['skippedSuite'] = 'each-test',
): TestRecord[] {
  const byId = new Map(tree.map((node) => [node.id, node]))
  const out: TestRecord[] = []
  /** Whether a test below `node` ended in a state other than skip: a test that ran is never folded away. */
  const anyRan = (node: TaskNode): boolean => {
    if (node.type === 'test') {
      const state = records.get(node.id)?.result?.state
      return state !== undefined && state !== 'skip' && state !== 'queued'
    }
    return node.children.some((child) => {
      const below = byId.get(child)
      return below !== undefined && anyRan(below)
    })
  }
  const visit = (node: TaskNode | undefined, titles: readonly string[]): void => {
    if (node === undefined) return
    if (node.type === 'test') {
      const record = records.get(node.id)
      out.push(record ?? { task: node, result: undefined, startedAt: null })
      return
    }
    if (
      node.type === 'suite' &&
      node.mode === 'skip' &&
      skippedSuite === 'one-result' &&
      !anyRan(node)
    ) {
      out.push(skippedSuiteRecord(node, [...titles, node.name]))
      return
    }
    const below = node.type === 'suite' ? [...titles, node.name] : titles
    for (const child of orders.get(node.id) ?? node.children) visit(byId.get(child), below)
  }
  for (const node of tree) if (node.type === 'file') visit(node, [])
  return out
}

/**
 * A suite skipped by its own modifier as one pending result titled with its name, as
 * jest-light-runner reports a skipped child without walking into it (`worker-runner.js`
 * `runTestBlock`).
 */
function skippedSuiteRecord(suite: SuiteTask, fullName: readonly string[]): TestRecord {
  return {
    task: {
      type: 'test',
      id: suite.id,
      parentId: suite.parentId,
      fileId: suite.fileId,
      name: suite.name,
      mode: 'skip',
      location: suite.location,
      tags: suite.tags,
      meta: suite.meta,
      fullName,
      dupIndex: 0,
      each: suite.each,
      concurrent: false,
      expectFail: false,
      timeoutMs: 0,
      retry: 0,
      repeats: 0,
    },
    result: {
      state: 'skip',
      durationMs: 0,
      startTime: 0,
      errors: [],
      retryErrors: [],
      attempts: 1,
      repeatIndex: 0,
      assertions: 0,
      passingAssertions: 0,
      skipReason: 'modifier',
    },
    startedAt: null,
  }
}

/** The shuffled child orders of a file: its suites' and its own. */
export function ordersOf(file: FileEvents): ReadonlyMap<TaskId, readonly TaskId[]> {
  const root = file.tree?.find((node) => node.type === 'file')
  if (root === undefined || file.result.childOrder === undefined) return file.orders ?? new Map()
  return new Map([...(file.orders ?? []), [root.id, file.result.childOrder]])
}

/** The file's own errors as Jest's `SerializableError`. */
function execErrorOf(errors: readonly SerializedError[]): TestResult['testExecError'] {
  const [first] = errors
  if (first === undefined) return undefined
  return {
    message: first.message,
    stack: first.stack ?? null,
    ...(first.code === undefined ? {} : { code: first.code }),
  }
}

/**
 * What an empty file is reported as: Jest fails a file with no test (TestScheduler.ts L176-L184).
 * @public
 */
export const NO_TESTS_MESSAGE = 'Your test suite must contain at least one test.'

/**
 * The stack of `new Error(NO_TESTS_MESSAGE)` as Jest has it (TestScheduler.ts L144-L150): one
 * frame, in Jest's own package under `node_modules`, so no code frame is printed for it. A real
 * stack would point into this package, which prints one wherever it is not installed.
 */
function noTestsStack(): string {
  return `Error: ${NO_TESTS_MESSAGE}\n    at TestScheduler.onResult (node_modules/@jest/core/build/index.js:1:1)`
}

/**
 * What a file that leaks is failed with under `--detectLeaks` (TestScheduler.ts L153-L169): the
 * message `onResult` builds, plain (Jest paints `EXPERIMENTAL FEATURE!` bold red, which a
 * reporter's style can't reach from here), with one frame in Jest's own package, as for
 * `NO_TESTS_MESSAGE`.
 * @public
 */
export const LEAK_MESSAGE: string =
  'EXPERIMENTAL FEATURE!\n' +
  'Your test suite is leaking memory. Please ensure all references are cleaned.\n' +
  '\n' +
  'There is a number of things that can leak memory:\n' +
  '  - Async operations that have not finished (e.g. fs.readFile).\n' +
  '  - Timers not properly mocked (e.g. setInterval, setTimeout).\n' +
  '  - Keeping references to the global scope.'

function noTestsResult(testFilePath: string): TestResult {
  return buildFailureTestResult(testFilePath, {
    message: NO_TESTS_MESSAGE,
    stack: noTestsStack(),
  })
}

/**
 * A file whose results the worker took with it, or a runner that failed it whole: Jest's runner
 * fails the whole file (`TestScheduler.ts` `onFailure`, L185-L200), so even tests that ended before
 * a crash leave no counts and no assertion.
 */
function discardedResult(file: FileEvents): TestResult {
  const error = execErrorOf([...file.result.errors, ...file.unhandled]) ?? {
    message: `the worker running the file exited (${JSON.stringify(file.result.workerExit)})`,
    stack: null,
  }
  return buildFailureTestResult(file.testFilePath, error)
}

/**
 * What `runTest.ts` L313-L337 sets on every file's result, a collected one too: `perfStats`,
 * `skipped` and `displayName`.
 */
function withPerfStats(result: TestResult, file: FileEvents, options: BuildOptions): TestResult {
  const runtime = file.endedAt - file.startedAt
  const testCount =
    result.numPassingTests + result.numFailingTests + result.numPendingTests + result.numTodoTests
  return {
    ...result,
    displayName: options.displayName,
    perfStats: {
      ...result.perfStats,
      end: file.endedAt,
      runtime,
      slow: runtime / 1000 > (options.slowTestThreshold ?? 5),
      start: file.startedAt,
    },
    skipped: testCount === result.numPendingTests,
  }
}

/**
 * One file's `TestResult`, with `failureMessage` left `null` (the text comes from
 * `jest-message-util`, asynchronously: `collect.ts` fills it).
 *
 * - A file that loaded and has no test result fails with `Your test suite must contain at least one
 *   test.`, whatever errors or leaks it holds (`onResult`, which tests only the results' length),
 *   unless the worker's runner failed it after it ran (`runnerFailed`): `runTest` rejected then.
 * - A file that ended with errors and no test that ran, or never loaded, is a runtime error:
 *   `testExecError` is its first error.
 * - A file with errors beside tests that ran has `testExecError` `{ message: '', stack }` with the
 *   errors joined by newlines, as Jest does for `unhandledErrors` (jestAdapterInit.ts L314-L319).
 * @public
 */
export function toTestResult(file: FileEvents, options: BuildOptions): TestResult {
  if (file.result.workerExit !== undefined) return discardedResult(file)
  const tests =
    file.tree === undefined
      ? []
      : testsInOrder(file.tree, file.records, ordersOf(file), options.skippedSuite)
  const assertionResults = tests.map((record) => toAssertionResult(record, options))
  const count = (status: Status): number =>
    assertionResults.filter((result) => result.status === status).length
  if (
    assertionResults.length === 0 &&
    file.tree !== undefined &&
    file.loadFailed !== true &&
    file.runnerFailed !== true
  ) {
    // `TestScheduler.onResult` (L144-L150) tests only `testResults.length === 0`, and before the
    // leaks check (L153), so a file that loaded and has no test result is "must contain at least
    // one test", whatever errors or leaks it holds: circus's `unhandledErrors` (a hook in a
    // describe with no test: `cli/empty-test-file-error-timing`) and an error that came after
    // circus had finished (a timer that throws: `cli/empty-test-file-timer-throws`) are dropped
    // with it. A file that never loaded, or that the runner failed, is `onFailure`'s and keeps its
    // own error.
    return noTestsResult(file.testFilePath)
  }
  if (file.result.leaks === true) {
    return buildFailureTestResult(file.testFilePath, {
      message: LEAK_MESSAGE,
      stack: `Error: ${LEAK_MESSAGE}\n    at TestScheduler.onResult (node_modules/@jest/core/build/index.js:1:1)`,
    })
  }
  if (file.result.resultsDiscarded === true) return discardedResult(file)
  const numFailingTests = count('failed')
  const numPassingTests = count('passed')
  const numPendingTests = count('pending')
  const numTodoTests = count('todo')
  const fileErrors = [...file.result.errors, ...file.unhandled]
  // Core finalizes a file whose import threw too, with only the file node: a tree with anything
  // else below it is a file that collected.
  const collected = file.tree?.some((node) => node.type !== 'file') === true
  if (options.collectOnly === true && collected) {
    // `collectTestsWithoutRunning` never reads `state.unhandledErrors`, so an error circus files
    // there (a hooks-only describe, say) is not the file's.
    return withPerfStats(
      makeCollectedTestResult(assertionResults, {
        displayName: options.displayName,
        testFilePath: file.testFilePath,
      }),
      file,
      options,
    )
  }
  const ran = tests.some((record) => record.result !== undefined)
  let testExecError: TestResult['testExecError']
  if (!ran) {
    testExecError = execErrorOf(fileErrors)
  } else if (fileErrors.length > 0) {
    testExecError = {
      message: '',
      stack: fileErrors.map(flattenSerializedError).join('\n'),
    }
  }
  const failed = testExecError !== undefined && !ran
  const results = failed ? [] : assertionResults
  const runtime = file.endedAt - file.startedAt
  const { snapshot } = file.result
  const testCount = numPassingTests + numFailingTests + numPendingTests + numTodoTests
  return {
    ...createEmptyTestResult(),
    console: undefined,
    displayName: options.displayName,
    failureMessage: null,
    numFailingTests,
    numPassingTests,
    numPendingTests,
    numTodoTests,
    perfStats: {
      end: file.endedAt,
      loadTestEnvironmentEnd: 0,
      loadTestEnvironmentStart: 0,
      runtime,
      setupAfterEnvEnd: 0,
      setupAfterEnvStart: 0,
      setupFilesEnd: 0,
      setupFilesStart: 0,
      slow: runtime / 1000 > (options.slowTestThreshold ?? 5),
      start: file.startedAt,
    },
    // jest-runner's runTest.ts: `skipped = testCount === numPendingTests`.
    skipped: !failed && testCount === numPendingTests,
    // `--logHeapUsage`: the heap after the file (runTest.ts L354-L357).
    ...(file.result.heapUsedBytes === undefined ? {} : { memoryUsage: file.result.heapUsedBytes }),
    snapshot:
      snapshot === undefined
        ? createEmptyTestResult().snapshot
        : {
            added: snapshot.added,
            fileDeleted: snapshot.fileDeleted,
            matched: snapshot.matched,
            unchecked: snapshot.unchecked,
            uncheckedKeys: [...snapshot.uncheckedKeys],
            unmatched: snapshot.unmatched,
            updated: snapshot.updated,
          },
    ...(testExecError === undefined ? {} : { testExecError }),
    testFilePath: file.testFilePath,
    testResults: results,
  }
}

/**
 * What the end of a run adds to the aggregate.
 * @public
 */
export interface RunEnd {
  readonly reason: 'passed' | 'failed' | 'interrupted' | 'terminated' | 'hangup'
  readonly snapshots: SnapshotRunSummary | undefined
  /** A reporter failed (Jest's `anyReporterErrors`). */
  readonly reporterFailed: boolean
  /**
   * An unhandled error no file owns reached the run: one a test's timer threw after its file had
   * ended, say, on which Jest's own process (or worker) would have crashed. It fails the run.
   */
  readonly unownedError?: boolean
}

/**
 * The aggregate's closing fields (TestScheduler.ts L87-L95 and L198-L212): `didUpdate`, snapshot
 * `failure`, `wasInterrupted` and `success`. Mutates `aggregated`.
 * @public
 */
export function finishAggregated(aggregated: AggregatedResult, end: RunEnd): void {
  const updateAll = end.snapshots?.update === 'all'
  const { snapshot } = aggregated
  // The obsolete snapshot files `cleanupSnapshots` found once every file ran (L203-L221).
  const removed = end.snapshots?.filesRemovedList ?? []
  snapshot.filesRemoved += removed.length
  snapshot.filesRemovedList = [...snapshot.filesRemovedList, ...removed]
  snapshot.didUpdate = updateAll
  snapshot.failure = !!(
    !updateAll &&
    (snapshot.unchecked || snapshot.unmatched || snapshot.filesRemoved)
  )
  aggregated.wasInterrupted =
    end.reason === 'interrupted' || end.reason === 'terminated' || end.reason === 'hangup'
  const anyTestFailures = !(
    aggregated.numFailedTests === 0 && aggregated.numRuntimeErrorTestSuites === 0
  )
  aggregated.success = !(
    anyTestFailures ||
    snapshot.failure ||
    end.reporterFailed ||
    end.unownedError === true
  )
}

/**
 * What a reporter finds in `failureDetails[i]`: Jest hands it the error itself, so a hook reads
 * `detail.message` (jest-junit's `noStackTrace` does). `--json` writes only the own enumerable keys
 * (`details`, the JSON of the thrown value: only an assertion error keeps `matcherResult`), since
 * an `Error`'s `message`, `stack` and `name` don't enumerate; here they are set the same way, on a
 * plain object.
 */
function failureDetailOf(error: SerializedError): unknown {
  const details = error.details ?? {}
  if (typeof details !== 'object' || details === null || Array.isArray(details)) return details
  const detail: Record<string, unknown> = { ...details }
  // A key the thrown value had as its own enumerable property (`this.name = …` in a constructor,
  // as dom-testing-library's `TestingLibraryElementError` sets it) stays enumerable: Jest's JSON
  // of the error keeps it, with the value as thrown (`details`, the JSON of the value: a thrown
  // `{ message: 'boom' }` is `{"message":"boom"}`, not the serializer's text for it). The worker
  // says which (`enumerableFields`): an own key of `details` may come from the value's `toJSON`
  // instead, and is then hidden, with the serializer's value, as is an own key of the value that
  // the `toJSON` left out of `details`.
  const field = (key: 'name' | 'message' | 'stack', value: unknown): void => {
    const enumerable =
      error.enumerableFields?.includes(key) === true &&
      (error.details === undefined || Object.hasOwn(detail, key))
    // `detail` still holds `details`' own copy of this key: only the keys `field` already ran for
    // are redefined.
    const kept = enumerable && Object.hasOwn(detail, key) ? detail[key] : value
    Object.defineProperty(detail, key, {
      writable: true,
      configurable: true,
      enumerable,
      // A message or stack can carry frames (`toThrow` prints the thrown error's): ours stay out
      // (D104).
      value: key !== 'name' && typeof kept === 'string' ? hideProvinoFrames(kept) : kept,
    })
  }
  field('name', error.name)
  field('message', error.message)
  if (error.stack !== undefined) field('stack', error.stack)
  return detail
}
