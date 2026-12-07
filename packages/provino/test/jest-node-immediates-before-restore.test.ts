// A file's last test queues work on Node's own immediates (`require('timers').setImmediate`, as a
// UI framework's `act` does) that reads a global a setup file set: Jest's test context keeps its
// globals until the file's context is dropped, so the work finds them and the file passes. Provino
// runs it before the worker's global is put back, held to the run Jest 30.5.2 recorded
// (`runtime/node-immediates-before-restore`): the callbacks, and the ones they queue, ran and read
// the setup file's global; a global the first file set is gone for the next.
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, describe, it } from 'provino'
import { assertMatchesGolden, linkEnvironments, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-node-immediates-before-restore')
const ID = 'runtime/node-immediates-before-restore'

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

describe('Node immediates a file leaves queued, against Jest 30.5.2', () => {
  it('run before the globals are restored, forked', async () => {
    await linkEnvironments(PARENT)
    assertMatchesGolden(ID, await provinoOn(ID, { parent: PARENT, argv: ['-w', '1'] }))
  })

  it('run before the globals are restored, in band', async () => {
    await linkEnvironments(PARENT)
    assertMatchesGolden(ID, await provinoOn(ID, { parent: PARENT, argv: ['-i'] }))
  })
})
