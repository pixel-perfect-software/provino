// jest-resolve has no extension alias: under `provino jest` a `.js` specifier loads the `.js` file
// beside a `.ts` one and a `.cjs` specifier the `.cjs` beside a `.cts`, as the run Jest 30.5.2
// recorded in `resolve/extension-alias-off` (a project under a tsconfig.json) did.
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, it } from 'provino'
import { assertMatchesGolden, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-extension-alias')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

it('resolve/extension-alias-off: a .js or .cjs specifier never finds a .ts or .cts source', async () => {
  const id = 'resolve/extension-alias-off'
  assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
})
