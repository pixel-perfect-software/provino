// A project file `transformIgnorePatterns` matches is one no transform takes under `provino jest`,
// as Jest 30.5.2's `ScriptTransformer.shouldTransform` decides: no `jest.mock` call in it is
// hoisted and no factory is checked for out-of-scope names, so a factory may read a `const`
// declared above it, and a `require` written above the call gets the real module. Held to the
// run Jest recorded (`module/transform-ignored-no-hoist`), with Provino's own transform standing in
// for Jest's default entry (the project names no transform) and with a transform the project names.
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, it } from 'provino'
import { assertMatchesGolden, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-transform-ignored')
const ID = 'module/transform-ignored-no-hoist'
const UNMATCHED = 'module/transform-unmatched-no-hoist'
const UNMATCHED_CJS = 'module/transform-unmatched-cjs-no-hoist'

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

it(`${ID}: no transform named, the default entry's patterns ignore the project's files: nothing is hoisted or checked`, async () => {
  assertMatchesGolden(ID, await provinoOn(ID, { parent: PARENT }))
})

it(`${ID}: a transform the project names, whose ignore patterns take the project's files out: nothing is hoisted or checked`, async () => {
  const config = { transform: { '\\.[cm]?[jt]s$': 'babel-jest' } }
  assertMatchesGolden(ID, await provinoOn(ID, { parent: PARENT, config }))
})

it(`${UNMATCHED}: a .js file under a transform the project names for .ts files only: nothing is hoisted or checked`, async () => {
  const config = { transform: { '\\.[cm]?ts$': 'babel-jest' } }
  assertMatchesGolden(UNMATCHED, await provinoOn(UNMATCHED, { parent: PARENT, config }))
})

it(`${UNMATCHED}: transform: {} takes no file: nothing is hoisted or checked`, async () => {
  assertMatchesGolden(
    UNMATCHED,
    await provinoOn(UNMATCHED, { parent: PARENT, config: { transform: {} } }),
  )
})

it(`${UNMATCHED_CJS}: Jest's default transform, whose pattern takes no .cjs file: nothing is hoisted or checked`, async () => {
  assertMatchesGolden(UNMATCHED_CJS, await provinoOn(UNMATCHED_CJS, { parent: PARENT }))
})
