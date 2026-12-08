// An awaiting caller's frame under `provino jest`: Jest 30.5.2's source-map support lays every frame
// out without V8's `async ` prefix (`at top (file:34:3)`, `at file:40:11` for an anonymous function),
// in `error.stack`, in a failure's message and in a console entry's trace. Held to the run Jest
// recorded (`cli/stack-async-frames`), in a forked worker and in band. Two differences are declared:
// an eval frame's origin (`eval at <anonymous> (file:line:column)`) names the position in the compiled
// code under `provino jest`, where Jest's source-map support maps it to the source; and a static
// method's frame names its receiver `Function` on a V8 that types a class constructor so (Node 22.15's),
// where the golden, recorded on a newer one, names the class. Jest's own frame does the same there.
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

/**
 * What V8 calls the receiver of a static method's frame (`CallSite.getTypeName()`): `Function` in
 * V8 12.4 (Node 22.15), which reports a class constructor so, and the class's own name in a newer
 * one (V8 14.6, Node 26). Asked of this process's engine, which is also the one the run's bin uses.
 */
function staticReceiverTypeName(): string | null {
  class Probe {
    static frame(): string | null {
      const holder: { stack?: unknown } = {}
      const previous = Error.prepareStackTrace
      Error.prepareStackTrace = (_error, sites) => sites
      try {
        Error.captureStackTrace(holder)
        const [site] = holder.stack as NodeJS.CallSite[]
        return site?.getTypeName() ?? null
      } finally {
        Error.prepareStackTrace = previous
      }
    }
  }
  return Probe.frame()
}

/** The frames the two differ on: code made at run time, and a static method's. */
const declaredFrame = (line: string): boolean =>
  line.includes('eval at') || /"at (?:Box|Function)\.make \(/.test(line)

/** Those frames of a `frames.json`, in the file's order. */
const declaredFrames = (capture: unknown): string[] =>
  String(capture)
    .split('\n')
    .filter(declaredFrame)
    .map((line) => line.trim())

/**
 * The declared differences. A static method's frame is laid out from `getTypeName()` and the
 * function's name (`@jest/source-map`'s `callSiteToString`, which Provino's frames follow), so on an
 * engine that types a class constructor `Function` it reads `Function.make`, in Jest too: recorded
 * with real Jest 30.5.2 on Node 22.15.0 (`provino-harness record --check` there differs from the
 * golden in that line alone). Where the engine names the class, the two agree and the pin says so.
 */
function declaredDifferences(): DeclaredDifference {
  const classTyped = staticReceiverTypeName() !== 'Function'
  return {
    golden: [
      '"at Box.make (async-frames.test.ts:56:5)",',
      '"at eval (eval at <anonymous> (async-frames.test.ts:69:14), <anonymous>:3:1)",',
      '"at evald (eval at <anonymous> (async-frames.test.ts:71:19), <anonymous>:1:32)",',
    ],
    provino: [
      classTyped
        ? '"at Box.make (async-frames.test.ts:56:5)",'
        : '"at Function.make (async-frames.test.ts:56:5)",',
      '"at eval (eval at <anonymous> (async-frames.test.ts:50:14), <anonymous>:3:1)",',
      '"at evald (eval at <anonymous> (async-frames.test.ts:52:19), <anonymous>:1:32)",',
    ],
    reason:
      'an eval frame keeps the compiled position of its origin; Jest maps it to the source. A static method frame reads Function.make where V8 types the class constructor Function, as in Jest',
    view: declaredFrames,
  }
}

/** The frames of `frames.json` that are not the declared ones, which are held to the golden's as they stand. */
const otherFrames = (capture: unknown): string[] =>
  String(capture)
    .split('\n')
    .filter((line) => !declaredFrame(line))

/** Holds the run to the golden, with the declared frames pinned and every other frame still compared. */
function assertMatches(id: string, run: RecordedRun): void {
  assertMatchesGolden(id, run, { declared: { 'file:frames.json': declaredDifferences() } })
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
