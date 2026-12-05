// A `moduleNameMapper` rule reaches the requires of packages in node_modules under `provino jest`,
// as jest-resolve maps every module's requests: a package that requires the mapped name gets the
// mapped copy from the first file on a worker, the same instance the test file gets. Held to the
// run Jest 30.5.2 recorded (`module/mapper-reach-shared`). The package a rule maps to is evaluated
// again in every file too, as jest-runtime evaluates every module in each test file's registry
// (`module/mapper-reach-target-per-file`).
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, it } from 'provino'
import { assertMatchesGolden, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-mapper-reach')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

it('module/mapper-reach-shared: a package that requires a mapped name gets the mapped copy, in a cold file too', async () => {
  const id = 'module/mapper-reach-shared'
  assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
})

it('module/mapper-reach-target-per-file: the package a rule maps to is evaluated again in every file, with its own files and a dependency only it imports', async () => {
  const id = 'module/mapper-reach-target-per-file'
  assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
})
