// Provino's own frames are hidden from failure text wherever Jest hides its own (D104): the user's
// frames stay, from a workspace checkout (`packages/<name>/src`) and from an install
// (`node_modules/provino/dist`, `node_modules/@provino/<name>`).
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'provino'
import { error } from '../internal/test-support.ts'
import { formatError, frames, isProvinoFrame } from './format.ts'

/** `<repo>/packages/`, where this checkout's packages are. */
const PACKAGES = fileURLToPath(new URL('../../../', import.meta.url))

function stackOf(...lines: string[]): string {
  return ['Error: boom', ...lines.map((line) => `    at ${line}`)].join('\n')
}

test('a checkout’s core and worker frames are left out, the test’s own stay', () => {
  const stack = stackOf(
    `Object.<anonymous> (/work/app/a.test.ts:3:11)`,
    `run (${PACKAGES}core/src/executor/executor.ts:640:9)`,
    `start (${PACKAGES}orchestrator/src/worker/start.ts:210:5)`,
    `file://${PACKAGES}provino/src/cli.ts:5:1`,
  )
  assert.deepEqual(frames(error('boom', { stack })), [
    'at Object.<anonymous> (/work/app/a.test.ts:3:11)',
  ])
})

test('an install’s frames are left out as a dependency’s are', () => {
  const stack = stackOf(
    `Object.<anonymous> (/work/app/a.test.ts:3:11)`,
    `run (/work/app/node_modules/provino/dist/worker/jest-runtime.js:1:100)`,
    `run (/work/app/node_modules/@provino/core/dist/index.js:1:100)`,
  )
  assert.deepEqual(frames(error('boom', { stack })), [
    'at Object.<anonymous> (/work/app/a.test.ts:3:11)',
  ])
})

test('an error whose every frame is a dependency’s or Node’s still shows the dependency’s frames', () => {
  // A callback a package queued (a scheduler's flush) throws with no frame of the user's on its stack.
  const stack = stackOf(
    'flush (/work/app/node_modules/ui/cjs/ui.development.js:19555:13)',
    'Immediate.loop (/work/app/node_modules/scheduler/cjs/scheduler.development.js:45:48)',
    `run (${PACKAGES}orchestrator/src/worker/start.ts:210:5)`,
    'process.processImmediate (node:internal/timers:574:21)',
  )
  expect(frames(error('window is not defined', { stack }))).toEqual([
    'at flush (/work/app/node_modules/ui/cjs/ui.development.js:19555:13)',
    'at Immediate.loop (/work/app/node_modules/scheduler/cjs/scheduler.development.js:45:48)',
  ])
  expect(formatError(error('window is not defined', { stack }))).toMatch(
    /ui\.development\.js:19555:13/,
  )
})

test('a dependency’s frames stay hidden beside one of the user’s', () => {
  const stack = stackOf(
    'flush (/work/app/node_modules/ui/index.js:1:1)',
    'Object.<anonymous> (/work/app/a.test.ts:3:11)',
  )
  expect(frames(error('boom', { stack }))).toEqual([
    'at Object.<anonymous> (/work/app/a.test.ts:3:11)',
  ])
})

test('an empty cause or aggregated error whose frames are a dependency’s is still skipped', () => {
  // Under the Jest dialect too: an error that says nothing is not printed for its library frames.
  const empty = error('', { stack: stackOf('flush (/work/app/node_modules/ui/index.js:1:1)') })
  const text = formatError(error('boom', { cause: empty, errors: [empty] }))
  expect(text).not.toMatch(/Caused by:|Also:/)
})

test('an error with only Node’s and Provino’s frames shows none', () => {
  const stack = stackOf(
    `run (${PACKAGES}core/src/executor/executor.ts:640:9)`,
    'process.processImmediate (node:internal/timers:574:21)',
  )
  expect(frames(error('boom', { stack }))).toEqual([])
})

test('a user’s own packages/core/src file is not Provino’s', () => {
  const stack = stackOf(`helper (/work/monorepo/packages/core/src/helper.ts:9:3)`)
  assert.deepEqual(frames(error('boom', { stack })), [
    'at helper (/work/monorepo/packages/core/src/helper.ts:9:3)',
  ])
  assert.match(formatError(error('boom', { stack })), /helper\.ts:9:3/)
})

test('a checkout under a path with a space is found through the percent-encoded frame', () => {
  const packages = '/work/my app/provino/packages/'
  assert.equal(
    isProvinoFrame(`at run (file:///work/my%20app/provino/packages/core/src/x.ts:1:1)`, packages),
    true,
  )
  assert.equal(isProvinoFrame(`at run (${packages}core/src/x.ts:1:1)`, packages), true)
})

test('the built umbrella of a checkout is Provino’s, a test or fixture under packages/ is not', () => {
  const packages = '/work/provino/packages/'
  assert.equal(isProvinoFrame(`at run (${packages}provino/dist/worker/a.js:1:1)`, packages), true)
  assert.equal(isProvinoFrame(`at t (${packages}provino/test/run.test.ts:1:1)`, packages), false)
  assert.equal(
    isProvinoFrame(`at f (${packages}harness/fixtures/a/b.test.ts:1:1)`, packages),
    false,
  )
})

test('an install’s frames are Provino’s whatever the checkout is', () => {
  assert.equal(
    isProvinoFrame('at r (/app/node_modules/provino/dist/worker/jest-runtime.js:1:1)', undefined),
    true,
  )
  assert.equal(
    isProvinoFrame('at r (/app/node_modules/@provino/core/dist/a.js:1:1)', undefined),
    true,
  )
  assert.equal(isProvinoFrame('at r (/app/src/provino/dist/a.js:1:1)', undefined), false)
})

test('the frames with no file a runner’s promise or generator call leaves are left out, as Jest leaves them out', () => {
  // Under `provino jest` a test runs inside a `new Promise` executor, and a generator test through
  // `Generator.next`: jest-message-util drops both frames (`ANONYMOUS_PROMISE_IGNORE`,
  // `ANONYMOUS_GENERATOR_IGNORE`).
  const stack = stackOf(
    'Object.<anonymous> (/work/app/a.test.ts:3:11)',
    'Generator.next (<anonymous>)',
    `provinoUserCall (${PACKAGES}core/src/executor/user-call.ts:30:20)`,
    'new Promise (<anonymous>)',
    'Promise (<anonymous>)',
  )
  expect(frames(error('boom', { stack }))).toEqual([
    'at Object.<anonymous> (/work/app/a.test.ts:3:11)',
  ])
})
