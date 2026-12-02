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
  readonly file: string
  readonly line: number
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
 * Why a test was skipped, when the runner can say (Track 12 needs it for parity). `cancelled`: the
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
  readonly id: TaskId
  /** `null` for a file. */
  readonly parentId: TaskId | null
  readonly fileId: TaskId
  readonly name: string
  readonly mode: RunMode
  readonly location: SourceLocation | null
  readonly tags: readonly string[]
  readonly meta: Readonly<Record<string, JsonValue>>
}

/**
 * A test file: the root of its task tree.
 * @public
 */
export interface FileTask extends TaskBase {
  readonly type: 'file'
  /** POSIX, relative to the project root. */
  readonly path: string
  readonly projectName: string
  readonly children: readonly TaskId[]
}

/**
 * A `describe` block.
 * @public
 */
export interface SuiteTask extends TaskBase {
  readonly type: 'suite'
  readonly children: readonly TaskId[]
  readonly each: boolean
  readonly concurrent: boolean
  readonly shuffle: boolean
}

/**
 * A test.
 * @public
 */
export interface TestTask extends TaskBase {
  readonly type: 'test'
  /** Describe titles, then the test title. No file name, never joined. */
  readonly fullName: readonly string[]
  /**
   * 0-based among tests in the same file with the same `fullName`, in declaration order (Track
   * 12's test identity; `testKey` in `@provino/harness` uses the same rule).
   */
  readonly dupIndex: number
  readonly each: boolean
  readonly concurrent: boolean
  /** `test.failing` (Jest) or `test.fails` (Vitest). */
  readonly expectFail: boolean
  readonly timeoutMs: number
  /** Retries configured for the test, not the attempt number. */
  readonly retry: number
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
  readonly name: string
  readonly message: string
  readonly stack?: string
  readonly code?: string
  readonly cause?: SerializedError
  readonly errors?: readonly SerializedError[]
  /**
   * The diff a dialect's runner shows under the message, as text: the thrown value's own string
   * `diff` (the Vitest dialect's failures carry Vitest's `processError` diff, T7.6).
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
  readonly state: TaskState
  readonly durationMs: number
  /** Monotonic ms, the same clock as each event's `t`. */
  readonly startTime: number
  readonly errors: readonly SerializedError[]
  /** Errors from earlier attempts, kept when the policy says so (`core.retry.keepEarlierErrors`). */
  readonly retryErrors: readonly SerializedError[]
  readonly attempts: number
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
