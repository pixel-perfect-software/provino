// An awaiting caller's frame under `provino jest`: Jest 30.5.2's source-map support lays every frame
// out without V8's `async ` prefix (`at top (file:34:3)`, `at file:40:11` for an anonymous function),
// in `error.stack`, in a failure's message and in a console entry's trace. Held to the run Jest
// recorded (`cli/stack-async-frames`), in a forked worker and in band. One difference is declared:
// an eval frame's origin (`eval at <anonymous> (file:line:column)`) names the position in the compiled
// code under `provino jest`, where Jest's source-map support maps it to the source.
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'provino'
import {
  assertMatchesGolden,
  type DeclaredDifference,
  provinoOn,
  type RecordedRun,
  WORK,
} from './recorded-run.ts'

/** Where the projects go: a directory of this file's own under `.work/`. */
const PARENT = join(WORK, 'stack-async-frames')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

/** The frames of code made at run time, the one place the two differ. */
const evalFrames = (capture: unknown): string[] =>
  String(capture)
    .split('\n')
    .filter((line) => line.includes('eval at'))
    .map((line) => line.trim())

const EVAL_ORIGIN: DeclaredDifference = {
  golden: [
    '"at eval (eval at <anonymous> (async-frames.test.ts:69:14), <anonymous>:3:1)",',
    '"at evald (eval at <anonymous> (async-frames.test.ts:71:19), <anonymous>:1:32)",',
  ],
  provino: [
    '"at eval (eval at <anonymous> (async-frames.test.ts:50:14), <anonymous>:3:1)",',
    '"at evald (eval at <anonymous> (async-frames.test.ts:52:19), <anonymous>:1:32)",',
  ],
  reason: 'an eval frame keeps the compiled position of its origin; Jest maps it to the source',
  view: evalFrames,
}

/** The frames of `frames.json` that are not the declared ones, which are held to the golden's as they stand. */
const otherFrames = (capture: unknown): string[] =>
  String(capture)
    .split('\n')
    .filter((line) => !line.includes('eval at'))

/** Holds the run to the golden, with the eval origin declared and every other frame still compared. */
function assertMatches(id: string, run: RecordedRun): void {
  assertMatchesGolden(id, run, { declared: { 'file:frames.json': EVAL_ORIGIN } })
  expect(otherFrames(run.files['frames.json'])).toEqual(
    otherFrames(run.fixture.golden.observed?.files?.['frames.json']),
  )
}

describe('the frames of an awaiting caller, against Jest 30.5.2', () => {
  const id = 'cli/stack-async-frames'

  it('in a forked worker: no `async` prefix, in a stack, a failure and a console trace', async () => {
    assertMatches(id, await provinoOn(id, { parent: PARENT }))
  })

  it('in band (-i): the same frames', async () => {
    assertMatches(id, await provinoOn(id, { parent: PARENT, argv: ['-i'] }))
  })
})
