import type { ReportPolicy } from '@provino/types'

/**
 * The `report` slice of the neutral policy (`@provino/policy`'s `neutralPolicy.report`), for the
 * reporters `provino/reporters` builds for a user, who names no dialect. This package may not
 * import the policy, so the values are written here; `provino`'s `reporters.test.ts` holds them
 * equal to the policy's.
 * @internal
 */
export const NEUTRAL_REPORT: ReportPolicy = Object.freeze({
  displaySeparator: ' > ',
  defaultReporters: Object.freeze(['default']),
  failureTitleBullet: null,
  listTestsForSingleFile: false,
  resultStatusSkipped: 'skipped',
  skippedSuite: 'each-test',
})
