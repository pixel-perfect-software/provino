/**
 * Stable codes for bench errors, so callers and tests assert on the code, not the text.
 * @public
 */
export type BenchErrorCode =
  | 'BENCH_INVALID_SAMPLES'
  | 'BENCH_INVALID_SPEC'
  | 'BENCH_UNSUPPORTED_PLATFORM'
  | 'BENCH_EXEC_FAILED'
  | 'BENCH_PROCESS_TABLE_UNAVAILABLE'
  | 'BENCH_GIT_UNAVAILABLE'
  | 'BENCH_DIRTY_TREE'
  | 'BENCH_TOO_FEW_RUNS'
  | 'BENCH_CACHE_CLEAR_FAILED'
  | 'BENCH_OUT_INVALID'
  | 'BENCH_OUT_WRITE_FAILED'
  | 'BENCH_UNKNOWN_SUITE'
  | 'BENCH_RUNNER_NOT_FOUND'
  | 'BENCH_RUNNER_NOT_BUILT'
  | 'BENCH_USAGE'
  | 'BENCH_CACHEGRIND_OUTPUT'
  | 'BENCH_CACHEGRIND_UNAVAILABLE'
  | 'BENCH_BASELINE_INVALID'
  | 'BENCH_LEG_FAILED'
  | 'BENCH_PROFILE_INVALID'
  | 'BENCH_NOT_PINNED'
  | 'BENCH_DAYS_INVALID'

/**
 * An error from `@provino/bench`. `cause` carries the underlying failure when there is one.
 * @public
 */
export class BenchError extends Error {
  override readonly name = 'BenchError'
  readonly code: BenchErrorCode

  constructor(code: BenchErrorCode, message: string, options?: { readonly cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause })
    this.code = code
  }
}
