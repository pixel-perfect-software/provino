// Files Jest runs as written, through `provino jest`, held to the runs Jest 30.5.2 recorded:
// a project transformer's output, in which Jest moves no mock call (only babel-jest's own preset
// hoists, inside its transform: `cli/transform-identity-as-written`), and a required project file
// whose extension no transform takes, which Jest runs as CommonJS (`cli/require-unknown-extension`).
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, describe, it } from 'provino'
import { assertMatchesGolden, linkEnvironments, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'transform-as-written')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

describe('files Jest runs as written, against Jest 30.5.2', () => {
  it('cli/transform-identity-as-written: a transformer that hoists nothing leaves every mock call where it is', async () => {
    await linkEnvironments(PARENT)
    const fixture = 'cli/transform-identity-as-written'
    assertMatchesGolden(fixture, await provinoOn(fixture, { parent: PARENT }))
  })

  it('cli/require-unknown-extension: a required .snap or .conf file runs as CommonJS', async () => {
    await linkEnvironments(PARENT)
    const fixture = 'cli/require-unknown-extension'
    assertMatchesGolden(fixture, await provinoOn(fixture, { parent: PARENT }))
  })
})
