// `require('module')` through `provino jest`, held to the run Jest 30.5.2 recorded
// (`module/module-builtin-class`): the test file gets a class extending Node's `Module`, whose
// `createRequire` loads through the file's module registry, so a module it loads is the instance the
// file's own `require` gives and a mock applies through it.
import { describe, it } from 'provino'
import { assertMatchesGolden, provinoOn } from './recorded-run.ts'

describe("provino jest: require('module')", () => {
  it("module/module-builtin-class: Jest's Module class, whose createRequire loads through the registry", async () => {
    const id = 'module/module-builtin-class'
    assertMatchesGolden(id, await provinoOn(id))
  })
})
