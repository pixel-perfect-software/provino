// An awaiting caller's frame under `provino jest`: Jest 30.5.2's source-map support lays every frame
// out without V8's `async ` prefix (`at top (file:34:3)`, `at file:40:11` for an anonymous function),
// in `error.stack`, in a failure's message and in a console entry's trace. Held to the run Jest
// recorded (`cli/stack-async-frames`), in a forked worker and in band.
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, describe, it } from 'provino'
import { assertMatchesGolden, provinoOn, WORK } from './recorded-run.ts'

/** Where the projects go: a directory of this file's own under `.work/`. */
const PARENT = join(WORK, 'stack-async-frames')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

describe('the frames of an awaiting caller, against Jest 30.5.2', () => {
  const id = 'cli/stack-async-frames'

  it('in a forked worker: no `async` prefix, in a stack, a failure and a console trace', async () => {
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
  })

  it('in band (-i): the same frames', async () => {
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT, argv: ['-i'] }))
  })
})
