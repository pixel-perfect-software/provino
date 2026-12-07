// A project transformer that writes `Error.prepareStackTrace` as it loads never reaches a test's
// stacks: a Node error keeps the test's header and frames. One that writes it at its first transform
// reaches that file's errors, and its `Error.stackTraceLimit` does not reach the test. Held to the
// run Jest 30.5.2 recorded (`module/transformer-stack-formatter`).
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, it } from 'provino'
import { assertMatchesGolden, linkEnvironments, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-transformer-stack-formatter')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

it('module/transformer-stack-formatter: a formatter a transformer set as it loaded never reaches a test', async () => {
  const id = 'module/transformer-stack-formatter'
  await linkEnvironments(PARENT)
  assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
})
