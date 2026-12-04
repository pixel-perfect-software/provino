// A window environment that hands the window Node's `Blob` and `FormData` in its constructor
// (an environment that respects Node's globals) gives the file what Jest gives it: Node's `Blob`, the
// window's own `File`, and a `FormData` entry that is an instance of Node's `Blob`. Held to the run
// Jest 30.5.2 recorded, through `provino jest` with one worker.
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, it } from 'provino'
import { assertMatchesGolden, linkEnvironments, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-window-node-globals')

beforeAll(() => linkEnvironments(PARENT))
afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

describe('a window environment with Node globals, against Jest 30.5.2', () => {
  it("env/jsdom-node-blob-form-data: Node's Blob and FormData on the window", async () => {
    const id = 'env/jsdom-node-blob-form-data'
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
  })
})
