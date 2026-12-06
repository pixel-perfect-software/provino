// `jest.resetModules()` and `jest.isolateModules` reach packages in node_modules under `provino jest`,
// as Jest's registry holds them too: after a reset, or inside an isolated registry, a package is
// evaluated again with fresh state (and so is its dependency), a builtin stays the same object, and
// a module that registers a flag on a shared registry as it loads can be loaded again. Held to the
// run Jest 30.5.2 recorded (`module/reset-modules-externals`).
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, it } from 'provino'
import { assertMatchesGolden, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-reset-externals')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

it('module/reset-modules-externals: a reset or an isolated registry evaluates node_modules packages again', async () => {
  const id = 'module/reset-modules-externals'
  assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
})
