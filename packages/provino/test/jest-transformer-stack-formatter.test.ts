// A project transformer's writes to `Error` stay where Jest keeps them, held to the runs Jest 30.5.2
// recorded: a formatter written as it loads never reaches a test, whether the worker, a global
// setup in the same process or a project environment loaded it; one written at a transform reaches
// that file's errors and no later file's; its `Error.stackTraceLimit` never reaches a test.
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, describe, it } from 'provino'
import { assertMatchesGolden, linkEnvironments, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-transformer-stack-formatter')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

const CASES: readonly (readonly [id: string, what: string])[] = [
  [
    'module/transformer-stack-formatter',
    'a formatter written as the transformer loaded never reaches a test; one written at a transform reaches only its file',
  ],
  [
    'module/transformer-stack-formatter-global-setup',
    'a formatter the transformer wrote as a global setup loaded it never reaches a test',
  ],
  [
    'module/transformer-stack-formatter-environment',
    'a formatter the transformer wrote as a project environment loaded never reaches a test',
  ],
]

describe('a transformer’s writes to Error, against Jest 30.5.2', () => {
  for (const [id, what] of CASES) {
    it(`${id}: ${what}, forked`, async () => {
      await linkEnvironments(PARENT)
      assertMatchesGolden(id, await provinoOn(id, { parent: PARENT, argv: ['-w', '1'] }))
    })

    it(`${id}: ${what}, in band`, async () => {
      await linkEnvironments(PARENT)
      assertMatchesGolden(id, await provinoOn(id, { parent: PARENT, argv: ['-i'] }))
    })
  }
})
