// `jest.retryTimes(n, { entireDescribe: true })` as Jest's reporters see it (T5.10, B23d): a custom
// reporter's `onTestCaseStart` and `onTestCaseResult` calls, and the results file, against what
// Jest 30.5.2 gave on the same projects (`cli/retry-entire-describe-reporter`, whose tests pass or
// fail, and `cli/retry-entire-describe-todo`, which adds a todo test). circus reports every
// `test_done`, so a dropped describe attempt is a result too, each test with its own status and
// passing assertions; the final result carries the counts of the attempt that stood.
import assert from 'node:assert/strict'
import { describe, it } from 'provino'
import type { Json } from './mask.ts'
import { provinoOn, RESULTS } from './recorded-run.ts'

const IDS = ['cli/retry-entire-describe-reporter', 'cli/retry-entire-describe-todo'] as const

interface Assertion {
  readonly fullName: string
  readonly status: string
  readonly invocations?: number
  readonly numPassingAsserts?: number
  readonly failureMessages: readonly string[]
}

/** Each test of the one file in a results file, as `name status invocations passing failures`. */
function assertions(results: Json | null | undefined, where: string): string[] {
  assert.ok(results !== null && results !== undefined, `${where}: no results file`)
  const files = (results as unknown as { testResults: { assertionResults: Assertion[] }[] })
    .testResults
  assert.equal(files.length, 1, `${where}: one test file`)
  return (files[0]?.assertionResults ?? []).map(
    (test) =>
      `${test.fullName} ${test.status} invocations=${test.invocations} numPassingAsserts=${test.numPassingAsserts} failures=${test.failureMessages.length}`,
  )
}

describe('provino jest reports a describe-level retry as Jest 30.5.2 did', () => {
  for (const ID of IDS)
    it(`calls onTestCaseResult once per describe attempt, and the results hold the last attempt (${ID})`, async () => {
      const run = await provinoOn(ID)
      const golden = run.fixture.golden.observed
      assert.equal(run.code, golden?.exitCode)
      const recorded = golden?.files?.['calls.txt']
      assert.ok(typeof recorded === 'string' && recorded.length > 0, 'the recording has calls')
      assert.equal(run.files['calls.txt'], recorded)
      assert.deepEqual(
        assertions(run.rawJson(RESULTS), 'Provino'),
        assertions(golden?.json?.[RESULTS], ID),
      )
    })
})
