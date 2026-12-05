// What a failure message says of an error's `cause`, through `provino jest`, held to the run Jest
// 30.5.2 recorded (`cli/error-cause-kinds`): only a string or an error is printed as `[cause]: …`,
// and the same rule applies down the chain. A cause that is null, undefined, a number or a plain
// object prints nothing. Each test's `failureMessages` entry is compared with the golden's; the
// file-level `message` is not, because Jest's own layout of a cause there (a `Cause:` block with a
// code frame) is a separate difference.
import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, describe, it } from 'provino'
import type { Json } from './mask.ts'
import { linkEnvironments, provinoOn, RESULTS, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-error-cause-kinds')
const ID = 'cli/error-cause-kinds'

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

/** Each test's title and its failure messages, in the order the file declares them. */
function failureMessages(results: Json | undefined): [string, Json][] {
  const files = (results as { testResults?: { assertionResults?: unknown[] }[] } | undefined)
    ?.testResults
  assert.ok(files !== undefined && files.length === 1, 'the results hold the one test file')
  return (files[0]?.assertionResults ?? []).map((entry) => {
    const { fullName, failureMessages: messages } = entry as {
      fullName: string
      failureMessages: Json
    }
    return [fullName, messages]
  })
}

describe('an error cause that is not a string or an error, against Jest 30.5.2', () => {
  it(`${ID}: only a string or an error cause is printed`, async () => {
    await linkEnvironments(PARENT)
    const run = await provinoOn(ID, { parent: PARENT })
    const recorded = failureMessages(run.fixture.golden.observed?.json?.[RESULTS])
    assert.equal(recorded.length, 9, 'the recording has the nine tests')
    assert.deepEqual(failureMessages(run.json[RESULTS]), recorded)
  })
})
