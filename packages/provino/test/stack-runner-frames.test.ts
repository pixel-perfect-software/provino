// A project's own stack walk under `provino jest`: below the project's code, `new Error().stack`
// holds only frames a dev-warning helper's usual filter drops (Jest's `node_modules/jest*`, Node's
// `node:internal/`, the engine's `(<anonymous>)`), so the first frame it keeps is the project's
// own, or none; and `Error.stackTraceLimit` is 100 in the worker, as jest-runner sets it. Held to
// the run Jest 30.5.2 recorded (`cli/stack-runner-frames`), in a forked worker and in band.
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, describe, it } from 'provino'
import { assertMatchesGolden, provinoOn, WORK } from './recorded-run.ts'

/** Where the projects go: a directory of this file's own under `.work/`. */
const PARENT = join(WORK, 'stack-runner-frames')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

describe('the frames below a project’s code, against Jest 30.5.2', () => {
  const id = 'cli/stack-runner-frames'

  it('in a forked worker: no frame of the runner’s own is left', async () => {
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
  })

  it('in band (-i): the same frames', async () => {
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT, argv: ['-i'] }))
  })
})
