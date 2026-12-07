// A `jest.mock`, `jest.doMock` or `jest.unmock` of a bare name that has a root `__mocks__` file is keyed
// by the name under `provino jest`, as jest-resolve's `getModuleID` keys it: it reaches every
// importer, including a package whose own `require` resolves to another installed copy. A name with no
// root mock stays keyed by the file each importer resolves. Held to the run Jest 30.5.2 recorded
// (`module/root-mock-by-name`).
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, it } from 'provino'
import { assertMatchesGolden, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-root-mock-by-name')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

it('module/root-mock-by-name: a mock call on a root-mocked name reaches an importer with a nested copy', async () => {
  const id = 'module/root-mock-by-name'
  assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
})
