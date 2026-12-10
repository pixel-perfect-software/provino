// The realm tier's ground truth: what jest-environment-node 30.5.2 gives a test file, which runs in a
// vm context of its own (`packages/harness/fixtures/realm/`, Jest-only black-box runs). Each fixture's
// test files open with `@provino-isolate realm`, which Jest ignores, so under `provino jest` each runs
// at the realm tier: its modules in its environment's vm context. A row that equals Jest has no
// declared difference; each one that still differs is declared, pinned on both sides, with the
// change that removes it.
import { describe, it } from 'provino'
import {
  assertMatchesGolden,
  type DeclaredDifference,
  describeRecorded,
  provinoOn,
} from './recorded-run.ts'

/** One file's capture, `golden` as Jest wrote it and `provino` as Provino does. */
function capture(
  path: string,
  golden: string,
  provino: string,
  reason: string,
): Record<string, DeclaredDifference> {
  return { [`file:${path}`]: { golden, provino, reason } }
}

/** Each fixture whose files pass under Jest, and what Provino still writes differently. */
const PASSING: readonly (readonly [id: string, declared: Record<string, DeclaredDifference>])[] = [
  ['realm/node-context-globals', {}],
  ['realm/intrinsics-per-file', {}],
  [
    'realm/expect-values',
    capture(
      'expect-values.txt',
      "a thrown assertion error is an Error: true\nits constructor is Error: false\nits constructor's parent is Error: true\nits constructor name: JestAssertionError\nits matcherResult is an Object: true\nexpect is a Function: true\ntest is a Function: true\ndescribe is a Function: true\njest.fn() is a Function: false\nexpect.any(Number) is an Object: true\nexpect.objectContaining({}) is an Object: true\nexpect.arrayContaining([]) is an Object: true\nexpect.getState() is an Object: true\n",
      "a thrown assertion error is an Error: false\nits constructor is Error: false\nits constructor's parent is Error: false\nits constructor name: MatcherResultError\nits matcherResult is an Object: false\nexpect is a Function: false\ntest is a Function: false\ndescribe is a Function: false\njest.fn() is a Function: false\nexpect.any(Number) is an Object: false\nexpect.objectContaining({}) is an Object: false\nexpect.arrayContaining([]) is an Object: false\nexpect.getState() is an Object: false\n",
      "the runtime's own objects are made in the worker's realm: Jest evaluates expect, jest-circus and jest-mock in the file's context, so its thrown assertion error, `expect`, `test`, `describe`, the asymmetric matchers and `expect.getState()` are the file's classes, where Provino's `expect` and core's test API are one set of objects for every file of the worker (re-rooting them per file is a change to `@provino/expect` and `@provino/core`); and the error's class is `@provino/expect`'s `MatcherResultError` at every tier, where Jest's is `JestAssertionError`",
    ),
  ],
  ['realm/mock-values', {}],
  ['realm/automock-values', {}],
  ['realm/external-values', {}],
  ['realm/json-values', {}],
  ['realm/builtin-values', {}],
  [
    'realm/require-errors',
    capture(
      'require-errors.txt',
      'a missing module: Error false, SyntaxError false, name Error, code MODULE_NOT_FOUND, constructor is Error false\na file that does not parse: Error false, SyntaxError false, name SyntaxError, code ERR_INVALID_TYPESCRIPT_SYNTAX, constructor is Error false\n',
      'a missing module: Error false, SyntaxError false, name Error, code MODULE_NOT_FOUND, constructor is Error false\na file that does not parse: Error false, SyntaxError false, name LoaderError, code LOADER_TRANSFORM_FAILED, constructor is Error false\n',
      "not the tier's: each error's realm is Jest's (no instanceof in the file's realm), but a TypeScript file the transform can't parse throws the loader's LoaderError (LOADER_TRANSFORM_FAILED) where Jest's throws Node's SyntaxError (ERR_INVALID_TYPESCRIPT_SYNTAX), at every tier",
    ),
  ],
  ['realm/promise-values', {}],
  ['realm/global-symbol-per-file', {}],
  ['realm/vm-wasm-table', {}],
  ['realm/node-teardown-globals', {}],
]

/** `realm/no-vm-context`: a custom environment class with no `getVmContext`. */
const NO_VM_CONTEXT: Record<string, DeclaredDifference> = {
  stderr: {
    golden:
      'Test environment found at "<root>/env-no-context.js" does not export a "getVmContext" method, which is mandatory from Jest 27. This method is a replacement for "runScript".',
    provino:
      '  ● Test suite failed to run\n    Test environment found at "<root>/env-no-context.js" does not export a "getVmContext" method, which is mandatory from Jest 27. This method is a replacement for "runScript".\nTest Suites: 1 failed, 1 total\nTests:       0 total',
    reason:
      "Jest's worker prints the text and exits with 1 before any result; Provino fails the file with Jest's text and reports the run's totals (exit code 1 in both)",
  },
}

// Every fixture is held below with its declared differences; this block holds the group complete.
/** The microtask-turn copies, held by `jest-microtask-turns.test.ts` with the recordings they copy. */
const MICROTASK_TURNS: readonly string[] = [
  'realm/microtask-turns',
  'realm/microtask-turns-jsdom',
  'realm/microtask-turns-skipped',
  'realm/microtask-turns-describe',
  'realm/microtask-turns-run-start',
  'realm/microtask-turns-run-start-test',
  'realm/microtask-turns-done',
  'realm/microtask-turns-retry',
  'realm/microtask-turns-handle-test-event',
  'realm/microtask-turns-handle-test-event-await',
  'realm/microtask-turns-handle-test-event-sync',
]

describeRecorded('provino jest: the realm fixtures, against Jest 30.5.2', 'realm/', [], {
  leftOut: [...PASSING.map(([id]) => id), 'realm/no-vm-context', ...MICROTASK_TURNS],
})

describe('provino jest: a file at the realm tier, against Jest 30.5.2', () => {
  for (const [id, declared] of PASSING) {
    const title = Object.keys(declared).length === 0 ? 'equals Jest' : 'differs only as declared'
    it(`${id}: ${title}`, async () => {
      assertMatchesGolden(id, await provinoOn(id), { declared })
    })
  }

  it('realm/no-vm-context: an environment with no getVmContext ends the run with exit code 1', async () => {
    const id = 'realm/no-vm-context'
    assertMatchesGolden(id, await provinoOn(id), { declared: NO_VM_CONTEXT })
  })
})
