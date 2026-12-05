/**
 * The `report` slice, read by `@provino/reporters` (Tracks 9 and 11).
 * @public
 */
export interface ReportPolicy {
  // research: track-01 L233
  /** Joins name parts in printed titles. Jest: `' › '`. Vitest: `' > '`. */
  readonly displaySeparator: string
  // research: track-01 L234, track-09 L562
  /** Default reporters. Jest: `['default']`. Vitest: `['default']`. */
  readonly defaultReporters: readonly string[]
  // research: track-01 L234
  /** Bullet before a failure title, or `null` for none. Jest: `' ●  '`. Vitest: n/a. */
  readonly failureTitleBullet: string | null
  /**
   * Whether the default reporter lists every test, as `verbose` does, in a run of exactly one test
   * file. Jest: `true` (`runJest` turns `verbose` on for one file unless `--silent` or `verbose:
   * false`, which the reporter's `silent` and `verbose` options carry). Vitest: `false`. Evidence:
   * `cli/report-single-file`, `-silent` and `-verbose-false`.
   */
  readonly listTestsForSingleFile: boolean
  // research: track-11 L522
  /** The status word for a skipped test in results. Jest: `pending`. Vitest: `skipped`. */
  readonly resultStatusSkipped: 'pending' | 'skipped'
  /**
   * How a suite skipped by its own modifier (`describe.skip`) is reported: each test under it as
   * skipped (`each-test`), or one skipped result titled with the suite's own name under its
   * parent's titles (`one-result`), which the totals count once. Nothing runs differently. Neutral,
   * Jest and Vitest: `each-test`. A Jest config that names jest-light-runner: `one-result` (that
   * runner never walks into a skipped child). Evidence: `policy/core-outcomes`,
   * `cli/light-runner-skipped-describe`.
   */
  readonly skippedSuite: 'each-test' | 'one-result'
}
