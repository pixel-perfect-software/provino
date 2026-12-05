// Track 5 §Types → Task tree. Nodes hold ids, never object links, so the tree is clone-safe and
// crosses threads as a flat list. Full names stay arrays; joining them is a dialect concern
// (`core.nameSeparator`).
import type { JsonValue } from '../clone-safe.ts'

/**
 * A task's id: a hash of the project and the file's relative path, plus the child index path
 * (as Vitest does). Stable across runs of the same file.
 * @public
 */
export type TaskId = string & { readonly __brand: 'TaskId' }

/**
 * A position in a source file. `line` and `column` are 1-based.
 * @public
 */
export interface SourceLocation {
  /** Path of the source file. */
  readonly file: string
  /** 1-based line number; 0 means unknown. */
  readonly line: number
  /** 1-based column number; 0 means unknown. */
  readonly column: number
}

/**
 * How a task was declared to run: normally, skipped, focused or as a todo.
 * @public
 */
export type RunMode = 'run' | 'skip' | 'only' | 'todo'

/**
 * Where a task is in its life.
 * @public
 */
export type TaskState = 'queued' | 'running' | 'pass' | 'fail' | 'skip' | 'todo'

/**
 * Why a test was skipped, when the runner can say (parity checks need it). `cancelled`: the
 * file was cancelled (a test-level `bail`) before the test ran or while its body ran.
 * @public
 */
export type SkipReason =
  | 'modifier'
  | 'only-filter'
  | 'name-filter'
  | 'condition'
  | 'dynamic'
  | 'cancelled'
  | 'unknown'

/**
 * The fields every task node has.
 * @public
 */
export interface TaskBase {
  /** The task's id, unique within the run. */
  readonly id: TaskId
  /** `null` for a file. */
  readonly parentId: TaskId | null
  /** The id of the file task this task belongs to. */
  readonly fileId: TaskId
  /** The title given to `describe` or `test`; for a file, its path relative to the project root. */
  readonly name: string
  /** One of `run`, `skip`, `only` or `todo`. */
  readonly mode: RunMode
  /** Where the task is declared, or `null` when no location is known. */
  readonly location: SourceLocation | null
  /** The tags given to the task. */
  readonly tags: readonly string[]
  /** Free-form JSON metadata attached to the task. */
  readonly meta: Readonly<Record<string, JsonValue>>
}

/**
 * A test file: the root of its task tree.
 * @public
 */
export interface FileTask extends TaskBase {
  /** Always `file`. */
  readonly type: 'file'
  /** POSIX, relative to the project root. */
  readonly path: string
  /** Name of the project the file belongs to. */
  readonly projectName: string
  /** Ids of the file's top-level suites and tests, in declaration order. */
  readonly children: readonly TaskId[]
}

/**
 * A `describe` block.
 * @public
 */
export interface SuiteTask extends TaskBase {
  /** Always `suite`. */
  readonly type: 'suite'
  /** Ids of the suite's suites and tests, in declaration order. */
  readonly children: readonly TaskId[]
  /** Whether the suite was made by `describe.each`. */
  readonly each: boolean
  /** Whether the suite's tests run concurrently. */
  readonly concurrent: boolean
  /** Whether the suite's children run in random order. */
  readonly shuffle: boolean
}

/**
 * A test.
 * @public
 */
export interface TestTask extends TaskBase {
  /** Always `test`. */
  readonly type: 'test'
  /** Describe titles, then the test title. No file name, never joined. */
  readonly fullName: readonly string[]
  /**
   * 0-based among tests in the same file with the same `fullName`, in declaration order (Track
   * 12's test identity; `testKey` in `@provino/harness` uses the same rule).
   */
  readonly dupIndex: number
  /** Whether the test was made by `test.each`. */
  readonly each: boolean
  /** Whether the test runs concurrently with its siblings. */
  readonly concurrent: boolean
  /** `test.failing` (Jest) or `test.fails` (Vitest). */
  readonly expectFail: boolean
  /** The test's timeout in milliseconds. */
  readonly timeoutMs: number
  /** Retries configured for the test, not the attempt number. */
  readonly retry: number
  /** How many extra times the test is repeated. */
  readonly repeats: number
}

/**
 * A node of the task tree. The one definition: the event stream, the reporter bus, IDE adapters
 * and the harness all use it.
 * @public
 */
export type TaskNode = FileTask | SuiteTask | TestTask

/**
 * An error as it crosses threads: plain data, with its cause chain and aggregate errors.
 * @public
 */
export interface SerializedError {
  /**
   * Phantom, never set: marks this as plain data, not an `Error` instance, so `CloneSafe` keeps
   * its extra fields (`code`, `diff`, …) instead of rejecting them.
   */
  readonly __record?: never
  /** The error's `name`. */
  readonly name: string
  /** The error's `message`. */
  readonly message: string
  /** The error's `stack`, when it had one. */
  readonly stack?: string
  /** The error's `code`, when it had one. */
  readonly code?: string
  /** The error's `cause`, serialized. */
  readonly cause?: SerializedError
  /** The errors of an `AggregateError`, serialized. */
  readonly errors?: readonly SerializedError[]
  /**
   * What a `cause` or an aggregated entry was when it was no error: `'string'` for a string,
   * `'other'` for any other value (`null`, a number, a plain object), in which case `message` is
   * its string form. Absent for an error and for the thrown value itself. A reporter that follows
   * only the causes a runner shows reads this instead of guessing from `message`.
   */
  readonly valueKind?: 'string' | 'other'
  // T7.6.
  /**
   * The diff a dialect's runner shows under the message, as text: the thrown value's own string
   * `diff` (the Vitest dialect's failures carry Vitest's `processError` diff).
   */
  readonly diff?: string
  /**
   * The matcher that failed, from the error's `matcherResult` (Jest's
   * `failureDetails[i].matcherResult`): its `name` and whether it `pass`ed. Only these two fields
   * cross; the rest of the result (messages, `actual`, `expected`) can hold anything.
   */
  readonly matcherResult?: { readonly name: string; readonly pass: boolean }
  /**
   * The thrown value as JSON, as Jest's `failureDetails[i]` has it in its `--json` output: an
   * error-like value is its own enumerable properties (an assertion error's `matcherResult` with
   * `actual`, `expected`, `message`, `name` and `pass`), a `bigint` anywhere in it is its literal
   * (`1n`). Absent when that JSON is `{}` (a plain `Error`, a thrown string, which Jest wraps in
   * an error of its own) or when it can't be made (a cyclic value); a reader takes `{}` for it.
   * Only the top-level error carries it, not its causes.
   */
  readonly details?: JsonValue
  /**
   * Which of `name`, `message` and `stack` were own enumerable properties of the thrown value
   * (`this.name = …` in a constructor), so `--json` shows them as Jest's JSON of the error does.
   * Set beside `details` only, and absent when none was.
   */
  readonly enumerableFields?: readonly ('name' | 'message' | 'stack')[]
  /** Where the error was thrown from in the user's code, when known. */
  readonly location?: SourceLocation
}

/**
 * One lazy value a failed test evaluated, as the failure report lists it (`@provino/lazy`'s
 * `evaluatedLazies`). Plain data, so it crosses a thread.
 * @public
 */
export interface LazyEvaluation {
  /** The key it was defined under. */
  readonly key: string
  /** Where its definition was written. */
  readonly site: SourceLocation
  /** Whether the definition is an `.override` of an outer one. */
  readonly override: boolean
  /** How long the evaluation took, dependencies included. */
  readonly ms: number
  /** Whether its definition threw or rejected (the test's error may be this one). */
  readonly failed: boolean
  /**
   * For a definition that failed: the keys being evaluated when it threw, the outermost read
   * first (`['cart', 'user']`: reading `cart` read `user`, which threw). Absent when it did not
   * fail, or when the error is not an object the runtime could mark.
   */
  readonly chain?: readonly string[]
}

/**
 * A task's outcome. Files and suites use the same shape; the test-only fields are zero or absent
 * on them.
 * @public
 */
export interface TaskResult {
  /** One of `queued`, `running`, `pass`, `fail`, `skip` or `todo`. */
  readonly state: TaskState
  /** How long the task took, in milliseconds. */
  readonly durationMs: number
  /** Monotonic ms, the same clock as each event's `t`. */
  readonly startTime: number
  /** The errors the task ended with. */
  readonly errors: readonly SerializedError[]
  /** Errors from earlier attempts, kept when the policy says so (`core.retry.keepEarlierErrors`). */
  readonly retryErrors: readonly SerializedError[]
  /** How many attempts ran, retries included. */
  readonly attempts: number
  /** Which repeat this result is for, counting from 0. */
  readonly repeatIndex: number
  /** `expect` calls made. */
  readonly assertions: number
  /** `expect` calls that passed (Jest's `numPassingAsserts`). */
  readonly passingAssertions: number
  /** Set when `state` is `skip`. */
  readonly skipReason?: SkipReason
  /** The note given to `ctx.skip(note)` or `test.todo`. */
  readonly note?: string
  /**
   * The lazy values a failed test evaluated, in the order they finished. Only a failed
   * `test-end` carries it, and only when the test evaluated any: a passing test pays nothing.
   */
  readonly lazies?: readonly LazyEvaluation[]
  /**
   * The ids of a suite's (or file's) children in the order the run put them in, when it reordered
   * them (a randomized run, `CorePolicy.shuffle`). A consumer that lists results as the runner's own
   * tree does reads this instead of the declared order; absent means the declared order.
   */
  readonly childOrder?: readonly TaskId[]
}
