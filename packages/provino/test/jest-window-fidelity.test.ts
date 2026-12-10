// What a Jest window file (jest-environment-jsdom through the Jest adapter) sees, held to the run
// Jest 30.5.2 recorded for each fixture, through `provino jest` with one worker: `window.event`
// read again through a descriptor put back after an assignment, a UI event with the window as its
// `view`, the window's own `AbortController`, `AbortSignal`, `URL` and `URLSearchParams`, which
// Node's own `Request` does not read, and the global's identity (a window file's is the window, a
// node file's is an untagged context global). At the realm tier (D283) the test runs in the
// environment's own context, so each equals Jest's.
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, it } from 'provino'
import { assertMatchesGolden, linkEnvironments, provinoOn, WORK } from './recorded-run.ts'

/** Where the projects go: a directory of this file's own under `.work/`, with the environments. */
const PARENT = join(WORK, 'jest-window-fidelity')

beforeAll(() => linkEnvironments(PARENT))
afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

describe("a Jest window file's global, against Jest 30.5.2", () => {
  it('env/jsdom-window-event-restore: putting back the descriptor saved before an assignment reads the live event again', async () => {
    const id = 'env/jsdom-window-event-restore'
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
  })

  it('env/jsdom-event-view: a UI event takes the window as its view', async () => {
    const id = 'env/jsdom-event-view'
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
  })

  it("env/jsdom-abort-signal: the window's AbortController and AbortSignal, so a signal with a listener equals a fresh one", async () => {
    const id = 'env/jsdom-abort-signal'
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
  })

  it("env/jsdom-node-fetch-abort-signal: Node's Request makes Node's signal while the test's AbortController is the window's", async () => {
    const id = 'env/jsdom-node-fetch-abort-signal'
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
  })

  it("env/jsdom-global-identity: the global reads as the window (constructor, tag, pretty-format's name)", async () => {
    const id = 'env/jsdom-global-identity'
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
  })

  it("env/node-global-identity: a node file's global is a context's, with no tag of Node's", async () => {
    const id = 'env/node-global-identity'
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
  })
})
