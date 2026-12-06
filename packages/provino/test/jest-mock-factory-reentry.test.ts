// A jest.mock factory that asks for its own module under `provino jest`: the factory runs again
// inside, as jest-runtime has no guard, and the inner require gets the partly loaded actual module a
// CommonJS cycle gives; a factory that never stops overflows the stack. Held to the run Jest 30.5.2
// recorded (`module/mock-factory-reentry`).
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, it } from 'provino'
import { assertMatchesGolden, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-mock-factory-reentry')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

it('module/mock-factory-reentry: a factory that requires its own module runs again inside, as a require cycle', async () => {
  const id = 'module/mock-factory-reentry'
  assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
})
