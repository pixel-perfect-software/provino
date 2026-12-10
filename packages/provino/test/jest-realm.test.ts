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

/** The runtime's own values (expect, the test API, mocks) are still the worker's at the realm tier. */
const RUNTIME_VALUES = "realm tier: Phase 7b (runtime values in the file's realm)"

/** One file's capture, `golden` as Jest wrote it and `provino` as Provino does. */
function capture(
  path: string,
  golden: string,
  provino: string,
  reason: string,
): Record<string, DeclaredDifference> {
  return { [`file:${path}`]: { golden, provino, reason } }
}

/** `realm/node-context-globals`'s capture, as Jest wrote it. */
const NODE_CONTEXT_GLOBALS =
  "global is globalThis: true\nBuffer is the main context's: true\nArrayBuffer is the main context's: true\nUint8Array is the main context's: true\nArray is the main context's: false\nObject is the main context's: false\nError is the main context's: false\nPromise is the main context's: false\nFunction is the main context's: false\nprocess is the main context's: false\nsetTimeout is the main context's: true\nError.stackTraceLimit: 100\nthe main context's Error.stackTraceLimit: 100\nSymbol.dispose is a symbol: true\nSymbol.asyncDispose is a symbol: true\nthe global's prototype is Object.prototype: false\nthe global's prototype is the main context's Object.prototype: false\nthe global's tag: [object Object]\nAbortController: accessor configurable\nArray: data writable configurable\nBlob: accessor configurable\nBuffer: data writable configurable enumerable\nError: data writable configurable\nEventTarget: accessor configurable\nPromise: data writable configurable\nTextEncoder: accessor configurable\nURL: accessor configurable\nWebAssembly: data writable configurable\nclearImmediate: data writable configurable enumerable\nconsole: data writable configurable enumerable\ncrypto: data writable configurable enumerable\ndescribe: data writable configurable enumerable\nexpect: data writable configurable enumerable\nfetch: data writable configurable enumerable\nglobal: data writable configurable enumerable\nnavigator: data writable configurable enumerable\nperformance: data writable configurable enumerable\nprocess: data writable configurable\nqueueMicrotask: data writable configurable enumerable\nsetImmediate: data writable configurable enumerable\nsetTimeout: data writable configurable enumerable\nstructuredClone: data writable configurable enumerable\ntest: data writable configurable enumerable\n"

/**
 * The four lazy globals jest-environment-node puts on its context as getters, which something of
 * Jest's evaluated in the context reads before the test (each getter then becomes a data property).
 * Provino's runtime runs in the worker's realm and reads none of them.
 */
const LAZY_READ_BY_JEST = ['crypto', 'fetch', 'navigator', 'structuredClone'] as const

/** What Provino writes for `realm/node-context-globals`: Jest's, with those four still getters. */
function nodeContextGlobalsProvino(): string {
  let text = NODE_CONTEXT_GLOBALS
  for (const name of LAZY_READ_BY_JEST) {
    text = text.replace(
      `${name}: data writable configurable enumerable`,
      `${name}: accessor configurable enumerable`,
    )
  }
  return text
}

/** Each fixture whose files pass under Jest, and what Provino still writes differently. */
const PASSING: readonly (readonly [id: string, declared: Record<string, DeclaredDifference>])[] = [
  [
    'realm/node-context-globals',
    capture(
      'globals.txt',
      NODE_CONTEXT_GLOBALS,
      nodeContextGlobalsProvino(),
      `${RUNTIME_VALUES}: Jest's runtime, evaluated in the file's context, reads ${LAZY_READ_BY_JEST.join(', ')} before the test, which turns each lazy getter into a data property; which of its reads does it is not traced yet`,
    ),
  ],
  ['realm/intrinsics-per-file', {}],
  [
    'realm/expect-values',
    capture(
      'expect-values.txt',
      "a thrown assertion error is an Error: true\nits constructor is Error: false\nits constructor's parent is Error: true\nits constructor name: JestAssertionError\nits matcherResult is an Object: true\nexpect is a Function: true\ntest is a Function: true\ndescribe is a Function: true\njest.fn() is a Function: false\nexpect.any(Number) is an Object: true\nexpect.objectContaining({}) is an Object: true\nexpect.arrayContaining([]) is an Object: true\nexpect.getState() is an Object: true\n",
      "a thrown assertion error is an Error: false\nits constructor is Error: false\nits constructor's parent is Error: false\nits constructor name: MatcherResultError\nits matcherResult is an Object: false\nexpect is a Function: false\ntest is a Function: false\ndescribe is a Function: false\njest.fn() is a Function: false\nexpect.any(Number) is an Object: false\nexpect.objectContaining({}) is an Object: false\nexpect.arrayContaining([]) is an Object: false\nexpect.getState() is an Object: false\n",
      `${RUNTIME_VALUES}: expect, its errors and asymmetric matchers and the test API are made in the worker's realm`,
    ),
  ],
  ['realm/mock-values', {}],
  [
    'realm/automock-values',
    capture(
      'automock-values.txt',
      'an object is an Object: true\na nested object is an Object: true\nan array is an Array: true\nan array passes Array.isArray: true\na regular expression is a RegExp: true\na date is a Date: false\na method is a Function: true\na method is a mock: true\na class is a Function: true\nan instance is an Object: true\n',
      'an object is an Object: false\na nested object is an Object: false\nan array is an Array: false\nan array passes Array.isArray: true\na regular expression is a RegExp: false\na date is a Date: false\na method is a Function: false\na method is a mock: true\na class is a Function: false\nan instance is an Object: false\n',
      `${RUNTIME_VALUES}: the automock builds its values with the worker's intrinsics`,
    ),
  ],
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
describeRecorded('provino jest: the realm fixtures, against Jest 30.5.2', 'realm/', [], {
  leftOut: [...PASSING.map(([id]) => id), 'realm/no-vm-context'],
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
