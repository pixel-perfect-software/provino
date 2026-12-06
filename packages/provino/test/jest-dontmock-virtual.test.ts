// A virtual mock followed by `dontMock` or `unmock` of the same name is accepted under `provino jest`,
// as jest-resolve's module id lookup checks the virtual mocks first; the name then stands for no
// module, so a require of it fails to find one. Held to the run Jest 30.5.2 recorded
// (`module/dontmock-virtual`).
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, it } from 'provino'
import { assertMatchesGolden, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-dontmock-virtual')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

it('module/dontmock-virtual: dontMock and unmock of a virtual name are accepted and leave no module behind', async () => {
  const id = 'module/dontmock-virtual'
  assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
})
