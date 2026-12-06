// A Jest environment class that extends jest-environment-node and holds a jsdom window as a property
// of its Node global: the global stays a Node one, so `window` is jsdom's own window and not the
// global, and the class's global carries the deletion mode jest-environment-node's constructor sets
// from `globalsCleanup`. Held to the run Jest 30.5.2 recorded, through `provino jest` with one worker.
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, it } from 'provino'
import { assertMatchesGolden, linkEnvironments, provinoOn, WORK } from './recorded-run.ts'

/** Where the projects go: a directory of this file's own under `.work/`, with the environments. */
const PARENT = join(WORK, 'jest-node-window-property')

beforeAll(() => linkEnvironments(PARENT))
afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

describe('a Jest Node environment whose global holds a window, against Jest 30.5.2', () => {
  it("env/node-global-window-property: the window stays jsdom's own, the global stays Node's, and the deletion mode is on the global", async () => {
    const id = 'env/node-global-window-property'
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
  })

  it("env/node-class-own-globals: a Node class's own navigator and Event reach the test, and no window name it lacks", async () => {
    const id = 'env/node-class-own-globals'
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
  })

  it("env/node-deletion-mode: the project's Node environment puts the configured deletion mode on the test's global, and a jsdom docblock file's has none", async () => {
    const id = 'env/node-deletion-mode'
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
  })
})
