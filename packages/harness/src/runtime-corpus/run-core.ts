// Runs one runtime-corpus test file through `@provino/core` (B07's temporary entry before
// `provino/node` exists, DECISIONS S4) and reduces the events to what a golden records: the trace,
// each test's title path, `dupIndex`, status, location and whether it carries errors, and the
// file's status, whether it carries errors, and what failed at collection.
import { pathToFileURL } from 'node:url'
import { createRuntime, type Runtime } from '@provino/core'
import { jestGlobals } from '@provino/dialect-jest/internal/runtime'
import { createMockRegistry } from '@provino/mock'
import { createBehaviourLoader, neutralPolicy } from '@provino/policy'
import type {
  CorePolicy,
  RuntimeEvent,
  RuntimeEventOf,
  RuntimeEventType,
  SerializedError,
  TaskId,
  TaskNode,
  TaskResult,
  TaskState,
  TestTask,
} from '@provino/types'
import { installGlobals } from '../internal/globals.ts'
import { unusedJestHost } from '../internal/unused-jest-host.ts'

/**
 * A task state as the result model names it. `no-result` is a task the core never reported an
 * ending for (or left `queued` or `running`): no golden has that status, so it never matches.
 */
export type Reported = 'passed' | 'failed' | 'skipped' | 'todo' | 'no-result'

/** A test as the comparison sees it. */
export interface CoreTest {
  readonly path: readonly string[]
  readonly dupIndex: number
  readonly status: Reported
  readonly location: { readonly line: number; readonly column: number } | null
  /** What its `test-end` result reports. The comparison only asks whether there are any. */
  readonly errors: readonly SerializedError[]
  /** The attempts it ran: its first, each retry and each repeat. */
  readonly attempts: number
  /**
   * The errors of the attempts that were retried, which the result keeps for the reporter (Jest's
   * `retryReasons`, printed under `logErrorsBeforeRetry`). Under `retry.keepEarlierErrors` they are
   * also in `errors`, as Vitest's result lists every attempt's.
   */
  readonly retryErrors: readonly SerializedError[]
}

/** One file's run under the core. */
export interface CoreRun {
  readonly trace: readonly string[]
  readonly tests: readonly CoreTest[]
  /**
   * `crashed` is a failed file with no tasks and a collection error. The result model has no file
   * status for a file of only todos, so `todo` matches no golden until a fixture records one.
   */
  readonly fileStatus: 'crashed' | Reported
  /** The errors on the `file-end` result: what the golden calls `fileError`. */
  readonly fileErrors: readonly SerializedError[]
  /** The errors on the `file-collect-end` event: what stopped the file from collecting. */
  readonly collectionErrors: readonly SerializedError[]
  /** Every suite's errors (a failed `beforeAll` or `afterAll`), in the order the suites ended. */
  readonly suiteErrors: readonly SerializedError[]
  /**
   * The `unhandled-error` events: who each was charged to (`'run'`, `'file'`, or a test's title
   * path), where it came from and its error. A test charged one has the error in `errors` and is
   * `failed` here, as a consumer of the events shows it.
   */
  readonly unhandled: ReadonlyArray<{
    readonly chargedTo: 'run' | 'file' | readonly string[]
    readonly origin: string
    readonly error: SerializedError
  }>
}

let imports = 0

/**
 * Runs `file` (absolute) under `policy`, with every key of `runtime.api`, so a new API function
 * needs no list here, and `trace` installed as globals for the duration, as the recorder's runners
 * would. `rootDir` is the fixture directory.
 */
export async function runUnderCore(
  file: string,
  rootDir: string,
  policy: CorePolicy,
  options: { readonly processErrors?: boolean } = {},
): Promise<CoreRun> {
  const events: RuntimeEvent[] = []
  const trace: string[] = []
  const runtime = await createRuntime({
    policy,
    behaviours: createBehaviourLoader(),
    sink: { emit: (event) => events.push(event) },
    // A fresh module instance per run: the query makes each import a new URL.
    // A native `import()` can't say where the file's evaluation ends, so the file is imported by a
    // module of its own whose body, which runs as the file's has finished, calls `evaluated`
    // (`ImportFile`): the same point the worker's loader reports.
    importFile: (path, evaluated) => {
      const url = `${pathToFileURL(path).href}?core-run=${++imports}`
      if (evaluated === undefined) return import(url)
      const hook = `__provinoEvaluated${imports}`
      Reflect.set(globalThis, hook, evaluated)
      return import(
        `data:text/javascript,${encodeURIComponent(`import ${JSON.stringify(url)};\nglobalThis[${JSON.stringify(hook)}]();`)}`
      ).finally(() => Reflect.deleteProperty(globalThis, hook))
    },
    rootDir,
    // The recorder runs both runners with `CI=1`.
    ci: true,
  })
  // Like the recorder's `trace`, it returns nothing: a test arrow that returns its result must not
  // trip `nonPromiseReturn`.
  const restore = installGlobals({
    trace: (step: string): void => {
      trace.push(step)
    },
    ...runtime.api,
    // Jest's own `jest.retryTimes`, over this runtime: the one part of `jest` a runtime fixture uses.
    jest: jestOverRuntime(runtime),
  })
  // The process's own listeners, for the fixtures whose errors come from timers and rejections: a
  // test process (`node:test`) has its own handlers, so those run in a child (`child.ts`).
  const stop = options.processErrors === true ? runtime.captureProcessErrors() : undefined
  // A deadline's timer never holds the process open (a run's worker port does), so a test that
  // waits out a real deadline would let `node --test` on Node 22 find an empty event loop.
  const keepAlive = setInterval(() => {}, 60_000)
  try {
    await runtime.runFile(file)
  } finally {
    clearInterval(keepAlive)
    stop?.()
    restore()
    await runtime.dispose()
  }
  return summarizeRun(events, trace, { keepEarlierErrors: policy.retry.keepEarlierErrors })
}

function findEvent<Type extends RuntimeEventType>(
  events: readonly RuntimeEvent[],
  type: Type,
): RuntimeEventOf<Type> | undefined {
  return events.find((event): event is RuntimeEventOf<Type> => event.type === type)
}

/** The result model's name for a task's final state. */
export function reported(state: TaskState | undefined): Reported {
  switch (state) {
    case 'pass':
      return 'passed'
    case 'fail':
      return 'failed'
    case 'skip':
      return 'skipped'
    case 'todo':
      return 'todo'
    case 'queued':
    case 'running':
    case undefined:
      return 'no-result'
  }
}

/**
 * Reduces what the core emitted for one file to a `CoreRun`. A collected test with no `test-end`
 * is `no-result`, and so is a file with no `file-end`: a core that drops an ending must fail the
 * comparison, not read as a skipped test.
 */
export function summarizeRun(
  events: readonly RuntimeEvent[],
  trace: readonly string[],
  options: { readonly keepEarlierErrors?: boolean } = {},
): CoreRun {
  const collected = findEvent(events, 'file-collect-end')
  const fileEnd = findEvent(events, 'file-end')
  const tasks: readonly TaskNode[] = collected?.tasks ?? []
  const results = new Map<TaskId, TaskResult>()
  for (const event of events) {
    if (event.type === 'test-end') results.set(event.id, event.result)
  }
  const charged = new Map<TaskId, SerializedError[]>()
  const unhandled: Array<CoreRun['unhandled'][number]> = []
  for (const event of events) {
    if (event.type !== 'unhandled-error') continue
    const owner = tasks.find((task) => task.id === event.ownerId)
    const chargedTo =
      owner === undefined || event.ownerId === null
        ? 'run'
        : owner.type === 'test'
          ? owner.fullName
          : 'file'
    unhandled.push({ chargedTo, origin: event.origin, error: event.error })
    if (event.ownerId !== null && owner?.type === 'test') {
      charged.set(event.ownerId, [...(charged.get(event.ownerId) ?? []), event.error])
    }
  }
  const tests = tasks
    .filter((task): task is TestTask => task.type === 'test')
    .map((task): CoreTest => {
      const result = results.get(task.id)
      const late = charged.get(task.id) ?? []
      return {
        path: task.fullName,
        dupIndex: task.dupIndex,
        status: late.length > 0 ? 'failed' : reported(result?.state),
        location:
          task.location === null
            ? null
            : { line: task.location.line, column: task.location.column },
        // In the order the attempts ran, as Vitest's result lists them: the retried attempts'
        // errors, then the one that ended the test.
        errors: [
          ...(options.keepEarlierErrors === true ? (result?.retryErrors ?? []) : []),
          ...(result?.errors ?? []),
          ...late,
        ],
        attempts: result?.attempts ?? 0,
        retryErrors: result?.retryErrors ?? [],
      }
    })
  const collectionErrors = collected?.errors ?? []
  const status = reported(fileEnd?.result.state)
  const crashed = status === 'failed' && tests.length === 0 && collectionErrors.length > 0
  return {
    trace,
    tests,
    fileStatus: crashed ? 'crashed' : status,
    fileErrors: [
      ...(fileEnd?.result.errors ?? []),
      ...unhandled.filter((item) => item.chargedTo === 'file').map((item) => item.error),
    ],
    collectionErrors,
    suiteErrors: events.flatMap((event) => (event.type === 'suite-end' ? event.result.errors : [])),
    unhandled,
  }
}

/** `jest` for a runtime fixture: the Jest dialect's real `jest.retryTimes` over `runtime`. */
function jestOverRuntime(runtime: Runtime): unknown {
  const globals = jestGlobals({
    ...unusedJestHost(runtime.api, createMockRegistry(), neutralPolicy.mock, 'a runtime fixture'),
    setDefaultTimeout: (ms) => runtime.setDefaultTimeout(ms),
    setDefaultRetry: (retry) => runtime.setDefaultRetry(retry),
    setDescribeRetry: (retry) => runtime.setDescribeRetry(retry),
  })
  return globals.jest
}
