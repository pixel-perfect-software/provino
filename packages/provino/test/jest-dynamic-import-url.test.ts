// `import()` of a value that is not a string, through `provino jest`, held to the run Jest 30.5.2
// recorded (`cli/dynamic-import-url-specifier`): V8 converts the specifier with ToString before
// jest-runtime's import callback sees it, so a `URL`, `pathToFileURL`'s result and an object
// with a `toString` load the module, and a Symbol rejects the call with a TypeError.
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, describe, it } from 'provino'
import { assertMatchesGolden, linkEnvironments, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-dynamic-import-url')
const ID = 'cli/dynamic-import-url-specifier'

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

describe('import() of a non-string specifier, against Jest 30.5.2', () => {
  it(`${ID}: a URL or an object loads the module it names, a Symbol rejects`, async () => {
    await linkEnvironments(PARENT)
    assertMatchesGolden(ID, await provinoOn(ID, { parent: PARENT }))
  })
})
