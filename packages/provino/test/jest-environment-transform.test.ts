// A project-local `testEnvironment` loads through the project's transform under `provino jest`, as
// jest-runtime's `requireAndTranspileModule` loads it: the environment module and what it requires
// from the project go through the project's transformer, a package in node_modules loads as it is.
// The project's environment is not needed by a file whose docblock picks another, and a docblock
// that names a project-local environment loads it the same way. Held to the run Jest 30.5.2
// recorded (`env/custom-environment-transform`). An environment written as an ES module (`.mjs`)
// loads with Node's own `import()`, as Jest's does, so a throw in it reads its own line
// (`env/custom-environment-esm-throws`).
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, it } from 'provino'
import { assertMatchesGolden, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-environment-transform')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

it('env/custom-environment-transform: a project-local environment and its typed helper go through the project transform, the docblock environments too', async () => {
  const id = 'env/custom-environment-transform'
  assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
})

it("env/custom-environment-esm-throws: an .mjs environment's throw reads the file's own line and column", async () => {
  const id = 'env/custom-environment-esm-throws'
  assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
})
