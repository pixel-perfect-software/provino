// `matcherCallStack` against the real engine: the frame names it cuts at are the ones
// `createExpect` calls a matcher through, so a rename in `expect.ts` fails here.
import assert from 'node:assert/strict'
import { describe, test } from 'provino'
import { matcherCallStack } from './call-stack.ts'
import { createExpect } from './expect.ts'
import { manualCurrentTest, testPolicy, testTable } from './internal/test-support.ts'
import { createMatcherRegistry } from './slot.ts'
import { createStateSource } from './state.ts'

function engine() {
  const source = createStateSource(manualCurrentTest(), { nameSeparator: ' ', expand: false })
  return createExpect({
    policy: testPolicy,
    table: testTable(),
    source,
    registry: createMatcherRegistry(),
  })
}

type Custom = Record<'taken' | 'nested', () => void>

describe('matcherCallStack', () => {
  test('a custom matcher runs inside the frames the helper cuts at', () => {
    const expect = engine()
    let raw = ''
    expect.extend({
      taken() {
        raw = new Error().stack ?? ''
        return { pass: true, message: () => '' }
      },
    })
    ;(expect(1) as unknown as Custom).taken()
    assert.match(raw, /at __EXTERNAL_MATCHER_TRAP__ /)
    assert.match(raw, /at (?:Proxy\.)?throwingMatcher /)
  })

  test('the first frame is the user`s call, and through `expect` in a matcher, its body', () => {
    const expect = engine()
    const stacks: string[] = []
    const passed = { pass: true, message: () => '' }
    expect.extend({
      taken() {
        stacks.push(matcherCallStack(undefined)())
        return passed
      },
      nested() {
        ;(expect(1) as unknown as Custom).taken()
        return passed
      },
    })
    function usersCall() {
      ;(expect(1) as unknown as Custom).taken()
    }
    function usersNestedCall() {
      ;(expect(1) as unknown as Custom).nested()
    }
    usersCall()
    usersNestedCall()
    const [direct, nested] = stacks.map((stack) => stack.split('\n')[0] ?? '')
    assert.match(direct ?? '', /at usersCall .*call-stack\.test\.ts/)
    assert.match(
      nested ?? '',
      /at Object\.nested .*call-stack\.test\.ts|at nested .*call-stack\.test\.ts/,
    )
  })

  test('a formatter that leaves the engine’s frames out of `.stack` changes nothing it reads', () => {
    // The worker's formatter under `ModulePolicy.stackRunnerFrames: 'hide'` drops the runner's
    // frames below a project's first one, the engine's among them, and carries its frame mapper.
    const engineFrame = /\b(?:throwingMatcher|__EXTERNAL_MATCHER_TRAP__)\b/
    const previous = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace')
    Error.prepareStackTrace = Object.assign(
      (error: Error, sites: NodeJS.CallSite[]) =>
        [String(error), ...sites.map((site) => `    at ${String(site)}`)]
          .filter((line) => !engineFrame.test(line))
          .join('\n'),
      { [Symbol.for('provino.mapCallSites')]: (sites: readonly NodeJS.CallSite[]) => sites },
    )
    try {
      const expect = engine()
      const stacks: string[] = []
      const passed = { pass: true, message: () => '' }
      expect.extend({
        taken() {
          stacks.push(matcherCallStack(undefined)())
          return passed
        },
        nested() {
          ;(expect(1) as unknown as Custom).taken()
          return passed
        },
      })
      function usersNestedCall() {
        ;(expect(1) as unknown as Custom).nested()
      }
      usersNestedCall()
      assert.match(
        stacks[0]?.split('\n')[0] ?? '',
        /at Object\.nested .*call-stack\.test\.ts|at nested .*call-stack\.test\.ts/,
      )
    } finally {
      if (previous === undefined) Reflect.deleteProperty(Error, 'prepareStackTrace')
      else Object.defineProperty(Error, 'prepareStackTrace', previous)
    }
  })

  test('under `.resolves`/`.rejects` it is the error made at the call', () => {
    const error = new Error('at the call')
    assert.equal(matcherCallStack(error)(), error.stack)
  })
})
