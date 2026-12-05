// A CommonJS module's `module.require` under `provino jest`: its own `require`, so a mocked
// module comes back mocked and Node's timers come through it. Held to the run Jest 30.5.2 recorded
// (`module/module-require-mocked`).
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, it } from 'provino'
import { assertMatchesGolden, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-module-require')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

it('module/module-require-mocked: module.require is the module’s own require, mocks and builtins included', async () => {
  const id = 'module/module-require-mocked'
  assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
})
