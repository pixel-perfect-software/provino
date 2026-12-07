// The first line of `error.stack` under `provino jest`: Jest's formatter writes `<name>: <message>`
// from the error's `name` (`Error` when empty) and `message` when the stack is first read, so an
// empty message keeps its `: ` and Node's own coded error loses its `[ERR_X]`. Held to the run Jest
// 30.5.2 recorded (`cli/stack-header`), in a forked worker and in band.
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, describe, it } from 'provino'
import { assertMatchesGolden, provinoOn, WORK } from './recorded-run.ts'

/** Where the projects go: a directory of this file's own under `.work/`. */
const PARENT = join(WORK, 'stack-header')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

describe('the header of a stack, against Jest 30.5.2', () => {
  const id = 'cli/stack-header'

  it('in a forked worker: each header is the name, a colon and the message', async () => {
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
  })

  it('in band (-i): the same headers', async () => {
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT, argv: ['-i'] }))
  })
})
