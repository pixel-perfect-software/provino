// The shape of the test API under `provino jest` and the errors of its argument checks, held to
// the run Jest 30.5.2 recorded (`facade/test-api-shape`): `test`, `it` and `describe` have
// Jest's finite tree of members, so a package that walks them ends, and a bad argument throws
// Jest's error before the call asks whether a test is running, inside a running test too.
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, it } from 'provino'
import { assertMatchesGolden, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-test-api')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

it("facade/test-api-shape: Jest's member tree, and each argument error thrown first, at collection and inside a test", async () => {
  const id = 'facade/test-api-shape'
  assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
})
