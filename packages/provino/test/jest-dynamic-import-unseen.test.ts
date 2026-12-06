// `import()` the loader's source rewrite can't see, through `provino jest` with Node's
// `--experimental-vm-modules`, held to the run Jest 30.5.2 recorded
// (`module/dynamic-import-unseen-by-rewrite`): a computed specifier and a call inside `eval` or
// `new Function` in a CommonJS test file, and a computed specifier in a file with no CommonJS
// syntax, each load the ES module beside the test file.
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, describe, it } from 'provino'
import { assertMatchesGolden, linkEnvironments, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-dynamic-import-unseen')
const ID = 'module/dynamic-import-unseen-by-rewrite'

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

describe('import() the source rewrite cannot see, against Jest 30.5.2', () => {
  it(`${ID}: a computed specifier, eval and new Function load the module, with no CommonJS syntax too`, async () => {
    await linkEnvironments(PARENT)
    assertMatchesGolden(ID, await provinoOn(ID, { parent: PARENT }))
  })
})
