// Track 5 §Types → Test context, current test, `.each`/`.for`.
import type { CorePolicy } from '../policy/core.ts'
import type { RuntimeHookKind } from './events.ts'
import type { TaskId, TestTask } from './tree.ts'

/**
 * The context a test receives. Dialects extend it (Vitest adds `expect`), and fixtures are merged
 * in by type.
 * @public
 */
export interface TestContext {
  /** The running test's task, read only. */
  readonly task: Readonly<TestTask>
  /** Aborted on timeout, bail or interrupt. */
  readonly signal: AbortSignal
  /** Skips the test at once, with an optional note. */
  skip(note?: string): never
  /** Skips the test when `condition` is true, with an optional note. */
  skip(condition: boolean, note?: string): void
  /** Attaches a message, with an optional kind, to the test's result. */
  annotate(message: string, kind?: string): Promise<void>
  /** Runs `fn` when the test ends, pass or fail; `timeoutMs` bounds it. */
  onTestFinished(fn: (ctx: TestContext) => void | Promise<void>, timeoutMs?: number): void
  /** Runs `fn` only if the test fails; `timeoutMs` bounds it. */
  onTestFailed(fn: (ctx: TestContext) => void | Promise<void>, timeoutMs?: number): void
}

/**
 * What is running in the current async context: a test (with its hooks), or a suite hook.
 * @public
 */
export interface Frame {
  readonly test: TestTask | null
  readonly hook: { readonly kind: RuntimeHookKind; readonly ownerId: TaskId } | null
  readonly fileId: TaskId
  /** The retry attempt, from 0. */
  readonly attempt: number
  /** The repeat (`repeats`), from 0; each repeat's attempts start at 0 again. 0 for suite hooks. */
  readonly repeat: number
}

/**
 * The retry a file sets for every test that declares none of its own (Jest's `jest.retryTimes`):
 * the runtime reads it when a suite starts running, so it covers tests registered before the call
 * and after it. `timing` and `keepEarlierErrors` are `CorePolicy.retry`'s keys: left out, the
 * policy's value stands. `timing` is read with `count` and `delay` when a suite starts;
 * `keepEarlierErrors` when a retry happens.
 * @public
 */
export interface DefaultRetry {
  /** Retries after the first attempt; 0 (or a number below 1) is none. */
  readonly count: number
  /** Milliseconds to wait before each retry. */
  readonly delay: number
  /** When a failed test retries, in place of the policy's `retry.timing`. */
  readonly timing?: CorePolicy['retry']['timing']
  /** Whether the errors of the attempts that were retried stay on the result, in place of the policy's. */
  readonly keepEarlierErrors?: boolean
}

/**
 * The retry of a whole describe block (Jest's `jest.retryTimes(n, { entireDescribe: true })`): when a
 * test below fails, the block's `beforeAll` hooks, every test below and its `afterAll` hooks run
 * again, up to `numRetries` times, and the last attempt's results stand.
 * @public
 */
export interface DescribeRetry {
  /** Retries after the first attempt. */
  readonly numRetries: number
  /** Whether the errors of the attempts that were discarded stay on each test's result. */
  readonly logErrorsBeforeRetry?: boolean | undefined
  /** Milliseconds to wait before each retry. */
  readonly waitBeforeRetry?: number | undefined
  /**
   * Whether a todo test below is reported once for each attempt that is dropped, as an attempt that
   * started and ended retried (jest-circus reports a todo test's `test_done` for every describe
   * attempt). Off, a dropped attempt reports nothing for a todo test.
   */
  readonly todoEachAttempt?: boolean | undefined
}

/**
 * What `Runtime.setDescribeRetry` answers: `set` when the block being collected took the retry,
 * `started` when the file's run had begun (a retry can only be set while collecting).
 * @public
 */
export type DescribeRetryResult = 'set' | 'started'

/**
 * The current-test lookup, backed by AsyncLocalStorage. Mocks and timers (attribution), lazy
 * values and expect state read it.
 * @public
 */
export interface CurrentTest {
  run<R>(frame: Frame, fn: () => R): R
  get(): Frame | undefined
  bind<F extends (...args: never[]) => unknown>(fn: F): F
}

/**
 * Loads a test file for the runtime to collect. The worker passes the loader's import here
 * (Track 1 §Module boundaries, rule 6), so the core never imports the loader.
 *
 * `evaluated`, when the loader can say so, is called synchronously as the file's own evaluation
 * ends, before its import promise settles: the run's turn clock starts there (what a chain the
 * module left running gets before the first function, `boundaryTurns.runStart`), not where the
 * caller's `await` resumes, which depends on how many promise hops the loader takes. A loader that
 * never calls it is counted from the settle.
 * @public
 */
export type ImportFile = (path: string, evaluated?: () => void) => Promise<unknown>

/**
 * The arguments a `.each` row passes: when every row is a tuple they spread, otherwise each row is
 * one argument (both runners decide for the whole table, not per row). The brackets stop the
 * check distributing over a mixed table's union of row types.
 * @public
 */
export type EachRowArgs<Row> = [Row] extends [readonly unknown[]] ? RowColumns<Row> : [Row]

/**
 * The columns of a table of tuple rows, one type per position. A table of several literal rows
 * is a union of tuples, and a callback that reads only the first columns is not assignable to a
 * rest parameter of that union, so the union is merged position by position into one tuple; a
 * callback that takes every column still has to accept each row's value at each position. A
 * table whose rows differ in length, or whose rows are arrays of no fixed length, keeps the rows.
 */
type RowColumns<Row extends readonly unknown[]> = number extends Row['length']
  ? [...Row]
  : IsUnion<Row['length']> extends true
    ? [...Row]
    : Zip<Shape<Row['length']>, Row> extends infer Columns extends unknown[]
      ? Columns
      : never

/** A tuple of `N` unknowns, the shape the columns are mapped over. */
type Shape<N extends number, S extends unknown[] = []> = S['length'] extends N
  ? S
  : Shape<N, [...S, unknown]>

/** Maps a tuple of unknowns to the column types of `Row`, one per position. */
type Zip<S extends unknown[], Row extends readonly unknown[]> = {
  [I in keyof S]: ColumnOf<Row, I>
}

/** The element at position `I` of `Row`, for each row type in a union. */
type ColumnOf<Row extends readonly unknown[], I> = Row extends unknown
  ? I extends keyof Row
    ? Row[I]
    : never
  : never

/** Whether `T` is a union of more than one type. */
type IsUnion<T, U = T> = T extends unknown ? ([U] extends [T] ? false : true) : never

/**
 * `.each` (rows spread into arguments) and `.for` (the row and the context).
 * @public
 */
export interface EachApi<Ctx> {
  each<const Row>(
    rows: readonly Row[],
  ): (name: string, fn: (...args: EachRowArgs<Row>) => unknown, timeoutMs?: number) => void
  for<const Row>(rows: readonly Row[]): (name: string, fn: (row: Row, ctx: Ctx) => unknown) => void
}
