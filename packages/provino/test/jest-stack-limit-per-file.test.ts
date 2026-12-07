// A shared package that raises `Error.stackTraceLimit` as it loads raises it for its own file only:
// the next file on the worker starts at the runner's 100 again, as jest-environment-node sets it on
// each file's context. Held to the run Jest 30.5.2 recorded (`module/stack-limit-per-file`).
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, it } from 'provino'
import { assertMatchesGolden, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-stack-limit-per-file')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

it('module/stack-limit-per-file: a limit a package raised does not reach the next file', async () => {
  const id = 'module/stack-limit-per-file'
  assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
})
