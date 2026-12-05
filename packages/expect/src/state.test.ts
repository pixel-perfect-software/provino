import assert from 'node:assert/strict'
import type { TestTask } from '@provino/types'
import { test } from 'provino'
import { manualCurrentTest, testTask } from './internal/test-support.ts'
import { createStateSource, type StateSourceOptions } from './state.ts'

/** A source over a manual current-test lookup, with `options` over the defaults. */
const sourceWith = (options: Partial<StateSourceOptions> = {}) => {
  const current = manualCurrentTest()
  const source = createStateSource(current, { nameSeparator: ' ', expand: true, ...options })
  return { current, source }
}

test('outside a test the file state is current, with expand and fresh counters', () => {
  const { source } = sourceWith()
  assert.equal(source.current(), source.file())
  assert.deepEqual(source.current(), {
    assertionCalls: 0,
    expectedAssertionsNumber: null,
    isExpectingAssertions: false,
    numPassingAsserts: 0,
    pendingAsync: new Set(),
    suppressedErrors: [],
    expand: true,
  })
})

test('each test gets its own state, named by the separator', () => {
  const { current, source } = sourceWith()
  const a = testTask('a', ['suite', 'a'])
  const b = testTask('b', ['suite', 'b'])
  current.enter(a)
  source.current().assertionCalls = 3
  current.enter(b)
  assert.equal(source.current().assertionCalls, 0)
  assert.equal(source.current().currentTestName, 'suite b')
  current.enter(a)
  assert.equal(source.current().assertionCalls, 3)
  assert.equal(source.current().currentTestName, 'suite a')
  assert.equal(source.stateOf('a', { attempt: 0, repeat: 0 })?.assertionCalls, 3)
  assert.equal(source.stateOf('missing', { attempt: 0, repeat: 0 }), undefined)
})

test('a new attempt of the same test starts over', () => {
  const { current, source } = sourceWith()
  const a = testTask('a')
  current.enter(a, 0)
  source.current().assertionCalls = 2
  current.enter(a, 1)
  assert.equal(source.current().assertionCalls, 0)
})

test('each repeat of a test starts over, as Vitest resets state per try', () => {
  const { current, source } = sourceWith()
  const a = testTask('a')
  current.enter(a, 0, 0)
  source.current().assertionCalls = 1
  source.current().custom = 'repeat 0'
  current.enter(a, 0, 1)
  assert.equal(source.current().assertionCalls, 0)
  assert.equal(source.current().custom, undefined)
})

test('an earlier attempt still running never replaces the live attempt`s state', () => {
  const { current, source } = sourceWith()
  const a = testTask('a')
  current.enter(a, 1)
  source.current().assertionCalls = 2
  source.current().expectedAssertionsNumber = 2
  // Attempt 0 timed out, but its body is still running: it reads its own state.
  current.enter(a, 0)
  source.current().assertionCalls++
  current.enter(a, 1)
  assert.equal(source.current().assertionCalls, 2)
  assert.equal(source.current().expectedAssertionsNumber, 2)
})

test('stateOf names the run: one that never read state has none', () => {
  const { current, source } = sourceWith()
  const a = testTask('a')
  current.enter(a, 0)
  source.current().numPassingAsserts = 1
  assert.equal(source.stateOf('a', { attempt: 0, repeat: 0 })?.numPassingAsserts, 1)
  assert.equal(source.stateOf('a', { attempt: 1, repeat: 0 }), undefined)
  assert.equal(source.stateOf('a', { attempt: 0, repeat: 1 }), undefined)
})

test('a test starts from the file state: keys carry, counters and expectation errors reset', () => {
  const { current, source } = sourceWith()
  Object.assign(source.file(), {
    custom: 'from beforeAll',
    assertionCalls: 7,
    expectedAssertionsNumber: 4,
    expectedAssertionsNumberError: new Error('file'),
    isExpectingAssertions: true,
    isExpectingAssertionsError: new Error('file'),
  })
  current.enter(testTask('a'))
  const state = source.current()
  assert.equal(state.custom, 'from beforeAll')
  assert.equal(state.expand, true)
  assert.equal(state.assertionCalls, 0)
  assert.equal(state.expectedAssertionsNumber, null)
  assert.equal(state.isExpectingAssertions, false)
  assert.equal('expectedAssertionsNumberError' in state, false)
  assert.equal('isExpectingAssertionsError' in state, false)
})

test('a key a test sets stays in that test', () => {
  const { current, source } = sourceWith()
  current.enter(testTask('a'))
  source.current().custom = 1
  current.enter(testTask('b'))
  assert.equal(source.current().custom, undefined)
  assert.equal(source.file().custom, undefined)
})

test('startFile gives a fresh file state with testPath and drops the tests', () => {
  const { current, source } = sourceWith()
  current.enter(testTask('a'))
  source.current().assertionCalls = 1
  source.startFile('/x/a.test.ts')
  assert.equal(source.stateOf('a', { attempt: 0, repeat: 0 }), undefined)
  assert.equal(source.file().testPath, '/x/a.test.ts')
  current.enter(testTask('a'))
  assert.equal(source.current().assertionCalls, 0)
  assert.equal(source.current().testPath, '/x/a.test.ts')
})

const first = { attempt: 0, repeat: 0 }

test('next-test: the next attempt takes the counters made outside a test, the file state is zeroed', () => {
  const { current, source } = sourceWith({ outsideTestCounts: 'next-test' })
  const file = source.file()
  const held = new Error('held')
  file.assertionCalls = 2
  file.numPassingAsserts = 2
  file.expectedAssertionsNumber = 3
  file.expectedAssertionsNumberError = new Error('number')
  file.isExpectingAssertions = true
  file.isExpectingAssertionsError = new Error('expecting')
  file.suppressedErrors.push(held)
  current.enter(testTask('a'))
  const state = source.current()
  assert.equal(state.assertionCalls, 2)
  assert.equal(state.numPassingAsserts, 2)
  assert.equal(state.expectedAssertionsNumber, 3)
  assert.equal(state.expectedAssertionsNumberError?.message, 'number')
  assert.equal(state.isExpectingAssertions, true)
  assert.equal(state.isExpectingAssertionsError?.message, 'expecting')
  assert.deepEqual(state.suppressedErrors, [held])
  assert.equal(file.assertionCalls, 0)
  assert.equal(file.numPassingAsserts, 0)
  assert.equal(file.expectedAssertionsNumber, null)
  assert.equal(file.expectedAssertionsNumberError, undefined)
  assert.equal(file.isExpectingAssertions, false)
  assert.equal(file.isExpectingAssertionsError, undefined)
  assert.deepEqual(file.suppressedErrors, [])
})

test('next-test: counters carry once, two attempts in a row, and are never taken back', () => {
  const { current, source } = sourceWith({ outsideTestCounts: 'next-test' })
  source.file().numPassingAsserts = 1
  current.enter(testTask('a'))
  source.current().numPassingAsserts += 1
  current.enter(testTask('b'))
  assert.equal(source.current().numPassingAsserts, 0)
  current.enter(null)
  source.current().numPassingAsserts = 4
  current.enter(testTask('c'))
  assert.equal(source.current().numPassingAsserts, 4)
  assert.equal(source.stateOf('a', first)?.numPassingAsserts, 2)
  assert.equal(source.file().numPassingAsserts, 0)
})

test('next-test: a retry attempt is a state of its own and takes only what came after', () => {
  const { current, source } = sourceWith({ outsideTestCounts: 'next-test' })
  source.file().assertionCalls = 1
  const a = testTask('a')
  current.enter(a, 0)
  assert.equal(source.current().assertionCalls, 1)
  current.enter(a, 1)
  assert.equal(source.current().assertionCalls, 0)
  current.enter(null)
  source.file().assertionCalls = 3
  current.enter(a, 2)
  assert.equal(source.current().assertionCalls, 3)
})

test('next-test: a concurrent pair, the first attempt made takes the counters', () => {
  const { current, source } = sourceWith({ outsideTestCounts: 'next-test' })
  source.file().assertionCalls = 1
  const a = testTask('a')
  const b = testTask('b')
  current.enter(a)
  assert.equal(source.current().assertionCalls, 1)
  current.enter(b)
  assert.equal(source.current().assertionCalls, 0)
  current.enter(a)
  assert.equal(source.current().assertionCalls, 1)
})

test('next-test: stateOf is a pure lookup, so a read moves no counts', () => {
  const { source } = sourceWith({ outsideTestCounts: 'next-test' })
  source.file().assertionCalls = 3
  assert.equal(source.stateOf('a', first), undefined)
  assert.equal(source.file().assertionCalls, 3)
  assert.equal(source.stateOf('a', first), undefined)
})

test('next-test: settle gives an attempt that counted nothing the counters at its end', () => {
  const { source } = sourceWith({ outsideTestCounts: 'next-test' })
  const file = source.file()
  file.isExpectingAssertions = true
  const state = source.settle('a', first)
  assert.equal(state?.isExpectingAssertions, true)
  assert.equal(state?.currentTestId, 'a')
  assert.equal(file.isExpectingAssertions, false)
  assert.equal(source.settle('a', first), state)
  assert.equal(source.stateOf('a', first), state)
  // Nothing to take: no state is made.
  assert.equal(source.settle('b', first), undefined)
})

test('next-test: counts left after an attempt settled empty reach the next attempt, not a later read of it', () => {
  const { current, source } = sourceWith({ outsideTestCounts: 'next-test' })
  assert.equal(source.settle('a', first), undefined)
  source.file().numPassingAsserts = 1
  assert.equal(source.stateOf('a', first), undefined)
  current.enter(testTask('b'))
  assert.equal(source.current().numPassingAsserts, 1)
})

test('next-test: counts that land in the file state after an attempt that had a state of its own go to the next attempt', () => {
  const { current, source } = sourceWith({ outsideTestCounts: 'next-test' })
  const a = testTask('a')
  current.enter(a, 0)
  source.current().numPassingAsserts = 1
  assert.equal(source.settle('a', first)?.numPassingAsserts, 1)
  current.enter(null)
  // An afterAll's assertion: the file state is current outside a test.
  source.current().numPassingAsserts = 2
  assert.equal(source.stateOf('a', first)?.numPassingAsserts, 1)
  current.enter(a, 1)
  assert.equal(source.current().numPassingAsserts, 2)
  assert.equal(source.file().numPassingAsserts, 0)
})

test('drop: the counters made outside a test reach no test', () => {
  const { current, source } = sourceWith()
  const file = source.file()
  file.assertionCalls = 2
  file.isExpectingAssertions = true
  current.enter(testTask('a'))
  assert.equal(source.current().assertionCalls, 0)
  assert.equal(source.current().isExpectingAssertions, false)
  assert.equal(file.assertionCalls, 2)
  assert.equal(source.settle('b', first), undefined)
})

test('the last-frame cache follows frames, and startFile clears it even for the same frame', () => {
  const { current, source } = sourceWith()
  const a = testTask('a')
  const b = testTask('b')
  current.enter(a)
  const stateA = source.current()
  assert.equal(source.current(), stateA)
  current.enter(b)
  const stateB = source.current()
  assert.notEqual(stateB, stateA)
  current.enter(a)
  assert.equal(source.current(), stateA)
  // The same frame object across a file boundary must not hand back the old file's state.
  source.startFile('/next.test.ts')
  const next = source.current()
  assert.notEqual(next, stateA)
  assert.equal(next.testPath, '/next.test.ts')
})

const late = (outsideTestCounts: 'drop' | 'next-test' = 'drop') =>
  sourceWith({ outsideTestCounts, lateAssertionCounts: 'running-test' })
const runOf = (task: TestTask) => ({ test: task, ...first })

test("running-test: an assertion in an ended test's context counts in the one test running", () => {
  const { current, source } = late()
  const a = testTask('a')
  const b = testTask('b')
  source.begin(runOf(a))
  current.enter(a)
  source.current().assertionCalls = 1
  const own = source.settle('a', first)
  source.end(runOf(a))
  source.begin(runOf(b))
  current.enter(b)
  source.current().assertionCalls = 1
  // A timer test a left: its frame is a's, which has ended. Its context stays a's; its count moves.
  current.enter(a)
  assert.equal(source.current(), own)
  source.live(source.current()).assertionCalls++
  assert.equal(own?.assertionCalls, 1)
  assert.equal(source.stateOf('b', first)?.assertionCalls, 2)
})

test('running-test: a test that asserted nothing has an ended state, so its timer never makes one', () => {
  const { current, source } = late()
  const a = testTask('a')
  const b = testTask('b')
  source.begin(runOf(a))
  source.end(runOf(a))
  assert.equal(source.stateOf('a', first)?.currentTestName, 'a')
  source.begin(runOf(b))
  current.enter(a)
  source.live(source.current()).assertionCalls++
  assert.equal(source.stateOf('a', first)?.assertionCalls, 0)
  // b had made no state: the late assertion makes it, as b's own first one would.
  assert.equal(source.stateOf('b', first)?.assertionCalls, 1)
  assert.equal(source.stateOf('b', first)?.currentTestName, 'b')
})

test('running-test: live redirects a state taken at the call once its test has ended', () => {
  const { current, source } = late()
  const a = testTask('a')
  const b = testTask('b')
  source.begin(runOf(a))
  current.enter(a)
  const taken = source.current()
  assert.equal(source.live(taken), taken)
  source.end(runOf(a))
  source.begin(runOf(b))
  assert.equal(source.live(taken), source.stateOf('b', first))
})

test('running-test: a run is its own from settle to end, so its onTestFinished counts in it', () => {
  const { current, source } = late()
  const a = testTask('a')
  source.begin(runOf(a))
  current.enter(a)
  const own = source.current()
  source.settle('a', first)
  // The callbacks run after the end-of-test check: still a's run, so a's counts and failures.
  source.live(own).assertionCalls++
  const failure = new Error('soft, in onTestFinished')
  source.live(own).suppressedErrors.push(failure)
  assert.equal(own.assertionCalls, 1)
  // `end` hands back what was held back after the check, so the attempt still fails with it.
  assert.deepEqual(source.end(runOf(a)), [failure])
  assert.deepEqual(own.suppressedErrors, [])
  assert.deepEqual(source.end(runOf(a)), [])
})

test('running-test: an assertion outside any test counts in the one test running', () => {
  const { current, source } = late()
  const b = testTask('b')
  // A timer a beforeAll, a describe body or the module scope left: its frame is no test's.
  source.begin(runOf(b))
  current.enter(null)
  assert.equal(source.live(source.file()), source.stateOf('b', first))
  source.end(runOf(b))
  assert.equal(source.live(source.file()), source.file())
})

test('running-test: with no test running it counts outside a test, which next-test carries on', () => {
  const a = testTask('a')
  const b = testTask('b')
  for (const [outside, carried] of [
    ['next-test', 1],
    ['drop', 0],
  ] as const) {
    const { current, source } = late(outside)
    source.begin(runOf(a))
    current.enter(a)
    source.end(runOf(a))
    source.live(source.current()).assertionCalls++
    assert.equal(source.file().assertionCalls, 1)
    source.begin(runOf(b))
    current.enter(b)
    assert.equal(source.current().assertionCalls, carried, outside)
  }
})

test("running-test: with several tests running it stays in its own, so concurrent tests never count each other's", () => {
  const { current, source } = late()
  const a = testTask('a')
  const b = testTask('b')
  const c = testTask('c')
  for (const task of [a, b, c]) source.begin(runOf(task))
  current.enter(a)
  const own = source.current()
  source.end(runOf(a))
  current.enter(b)
  source.current()
  current.enter(c)
  source.current()
  current.enter(a)
  source.live(source.current()).assertionCalls++
  assert.equal(own.assertionCalls, 1)
  assert.equal(source.stateOf('b', first)?.assertionCalls, 0)
  assert.equal(source.stateOf('c', first)?.assertionCalls, 0)
  assert.equal(source.live(source.file()), source.file())
})

test("drop: an assertion in an ended test's context stays in that test's state", () => {
  const { current, source } = sourceWith()
  const a = testTask('a')
  const b = testTask('b')
  source.begin(runOf(a))
  current.enter(a)
  const own = source.current()
  source.settle('a', first)
  assert.deepEqual(source.end(runOf(a)), [])
  source.begin(runOf(b))
  current.enter(b)
  source.current()
  current.enter(a)
  source.live(source.current()).assertionCalls++
  assert.equal(own.assertionCalls, 1)
  assert.equal(source.stateOf('b', first)?.assertionCalls, 0)
  assert.equal(source.live(own), own)
  assert.equal(source.live(source.file()), source.file())
})
