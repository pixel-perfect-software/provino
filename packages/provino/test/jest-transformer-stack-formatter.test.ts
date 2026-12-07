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

const ID = 'module/transformer-stack-formatter'

it(`${ID}: a formatter a transformer set as it loaded never reaches a test, forked`, async () => {
  await linkEnvironments(PARENT)
  assertMatchesGolden(ID, await provinoOn(ID, { parent: PARENT }))
})

it(`${ID}: the same in band`, async () => {
  await linkEnvironments(PARENT)
  assertMatchesGolden(ID, await provinoOn(ID, { parent: PARENT, argv: ['-i'] }))
})
