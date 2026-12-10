// The realm tier's ground truth: what jest-environment-node 30.5.2 gives a test file, which runs in a
// vm context of its own (`packages/harness/fixtures/realm/`, Jest-only black-box runs). Each fixture's
// test files open with `@provino-isolate realm`, which Jest ignores. Provino has no realm tier yet, so
// under `provino jest` each of those files fails to load (the loader's "the realm tier is not
// implemented yet"): every capture is a declared difference, pinned on both sides, and each one
// names the change that removes it.
import { describe, it } from 'provino'
import {
  assertMatchesGolden,
  type DeclaredDifference,
  describeRecorded,
  provinoOn,
} from './recorded-run.ts'

/** Why every capture differs today, and what removes it. */
const NOT_BUILT =
  'realm tier: Phase 7. Provino has no realm tier yet, so a file with @provino-isolate realm fails to load and writes nothing'

/** Jest's totals for `files` files of one passing test each. */
function passed(files: number): string {
  return `Test Suites: ${files} passed, ${files} total\nTests:       ${files} passed, ${files} total`
}

/** What Provino prints for `files` files that each fail to load at the realm tier. */
function failedToLoad(files: number): string {
  const failure =
    '  ● Test suite failed to run\n    LoaderError: the realm tier is not implemented yet.\n'
  return `${failure.repeat(files)}Test Suites: ${files} failed, ${files} total\nTests:       0 total`
}

/**
 * The declared differences of a fixture whose `files` test files pass under Jest and write
 * `captures` (Jest's text, from the golden): Provino exits 1, prints each file's load failure and
 * writes none of them.
 */
function failsToLoad(
  files: number,
  captures: Readonly<Record<string, string>>,
): Record<string, DeclaredDifference> {
  return {
    exitCode: { golden: 0, provino: 1, reason: NOT_BUILT },
    stderr: { golden: passed(files), provino: failedToLoad(files), reason: NOT_BUILT },
    ...Object.fromEntries(
      Object.entries(captures).map(([path, text]) => [
        `file:${path}`,
        { golden: text, provino: null, reason: NOT_BUILT },
      ]),
    ),
  }
}

/** Each fixture whose files pass under Jest: its id, its test files, and Jest's captured files. */
const PASSING: readonly (readonly [id: string, files: number, captures: Record<string, string>])[] =
  [
    [
      'realm/node-context-globals',
      1,
      {
        'globals.txt':
          "global is globalThis: true\nBuffer is the main context's: true\nArrayBuffer is the main context's: true\nUint8Array is the main context's: true\nArray is the main context's: false\nObject is the main context's: false\nError is the main context's: false\nPromise is the main context's: false\nFunction is the main context's: false\nprocess is the main context's: false\nsetTimeout is the main context's: true\nError.stackTraceLimit: 100\nthe main context's Error.stackTraceLimit: 100\nSymbol.dispose is a symbol: true\nSymbol.asyncDispose is a symbol: true\nthe global's prototype is Object.prototype: false\nthe global's prototype is the main context's Object.prototype: false\nthe global's tag: [object Object]\nAbortController: accessor configurable\nArray: data writable configurable\nBlob: accessor configurable\nBuffer: data writable configurable enumerable\nError: data writable configurable\nEventTarget: accessor configurable\nPromise: data writable configurable\nTextEncoder: accessor configurable\nURL: accessor configurable\nWebAssembly: data writable configurable\nclearImmediate: data writable configurable enumerable\nconsole: data writable configurable enumerable\ncrypto: data writable configurable enumerable\ndescribe: data writable configurable enumerable\nexpect: data writable configurable enumerable\nfetch: data writable configurable enumerable\nglobal: data writable configurable enumerable\nnavigator: data writable configurable enumerable\nperformance: data writable configurable enumerable\nprocess: data writable configurable\nqueueMicrotask: data writable configurable enumerable\nsetImmediate: data writable configurable enumerable\nsetTimeout: data writable configurable enumerable\nstructuredClone: data writable configurable enumerable\ntest: data writable configurable enumerable\n",
      },
    ],
    [
      'realm/intrinsics-per-file',
      2,
      {
        'first.txt':
          "another file's Array.prototype patch: false\nMath.random is another file's mock: false\n",
        'second.txt':
          "another file's Array.prototype patch: false\nMath.random is another file's mock: false\n",
      },
    ],
    [
      'realm/expect-values',
      1,
      {
        'expect-values.txt':
          "a thrown assertion error is an Error: true\nits constructor is Error: false\nits constructor's parent is Error: true\nits constructor name: JestAssertionError\nits matcherResult is an Object: true\nexpect is a Function: true\ntest is a Function: true\ndescribe is a Function: true\njest.fn() is a Function: false\nexpect.any(Number) is an Object: true\nexpect.objectContaining({}) is an Object: true\nexpect.arrayContaining([]) is an Object: true\nexpect.getState() is an Object: true\n",
      },
    ],
    [
      'realm/mock-values',
      1,
      {
        'mock-values.txt':
          'mock is an Object: false\nmock.calls is an Array: false\na call is an Array: false\nmock.results is an Array: false\na result is an Object: false\nmock.contexts is an Array: false\nmock.instances is an Array: false\na spy is a Function: false\ntoStrictEqual(fn.mock.calls, [[1]]) passes: true\n',
      },
    ],
    [
      'realm/automock-values',
      1,
      {
        'automock-values.txt':
          'an object is an Object: true\na nested object is an Object: true\nan array is an Array: true\nan array passes Array.isArray: true\na regular expression is a RegExp: true\na date is a Date: false\na method is a Function: true\na method is a mock: true\na class is a Function: true\nan instance is an Object: true\n',
      },
    ],
    [
      'realm/external-values',
      1,
      {
        'external-values.txt':
          "its [] is an Array: true\nits {} is an Object: true\nits new Error() is an Error: true\nan instance of its class is an Object: true\nits class is a Function: true\nits Array is the test's: true\nit reads the global the test set: true\n",
      },
    ],
    [
      'realm/json-values',
      1,
      {
        'json-values.txt':
          "the module is an Object: true\nan array in it is an Array: true\nan object in it is an Object: true\nits prototype is the test's Object.prototype: true\n",
      },
    ],
    [
      'realm/builtin-values',
      1,
      {
        'builtin-values.txt':
          "an fs error is an Error: false\nan fs error is a native error: true\na new EventEmitter is an Object: false\npath.parse() is an Object: false\nstructuredClone({}) is an Object: false\nstructuredClone([]) is an Array: false\nnew TextEncoder().encode('') is a Uint8Array: true\nBuffer.from('a') is a Uint8Array: true\nprocess.memoryUsage() is an Object: false\nprocess.argv is an Array: false\n",
      },
    ],
    [
      'realm/require-errors',
      1,
      {
        'require-errors.txt':
          'a missing module: Error false, SyntaxError false, name Error, code MODULE_NOT_FOUND, constructor is Error false\na file that does not parse: Error false, SyntaxError false, name SyntaxError, code ERR_INVALID_TYPESCRIPT_SYNTAX, constructor is Error false\n',
      },
    ],
    [
      'realm/promise-values',
      1,
      {
        'promise-values.txt':
          ".resolves is a Promise: true\n.rejects is a Promise: true\njest.isolateModulesAsync() is a Promise: false\nan async function's result is a Promise: true\na .resolves prototype is the test's: true\n",
      },
    ],
    [
      'realm/global-symbol-per-file',
      2,
      {
        'first.txt':
          "another file's value under the key: false\nSymbol.for is one registry with the main context: true\n",
        'second.txt':
          "another file's value under the key: false\nSymbol.for is one registry with the main context: true\n",
      },
    ],
    [
      'realm/vm-wasm-table',
      1,
      {
        'vm-wasm-table.txt':
          "there, an exported function is a Function: true\nthere, a table entry is a Function: true\nthere, a table entry returns: 42\nthere, a new Table is a WebAssembly.Table: true\nthere, a memory buffer is an ArrayBuffer: true\nthere, a subclass instance is an ArrayBuffer: true\nthere, a primitive is an ArrayBuffer: false\nits ArrayBuffer is the test's: true\nits WebAssembly is the test's: false\nits Function is the test's: false\na buffer made there is an ArrayBuffer: true\nan exported function made there is a Function: false\n",
      },
    ],
    [
      'realm/node-teardown-globals',
      1,
      {
        'teardown.txt':
          "typeof expect: function\ntypeof test: function\ntypeof process: object\ntypeof setTimeout: function\ntypeof Buffer: function\ntypeof Array: function\ntypeof the held object: object\nthe held object's property: yes\n",
      },
    ],
  ]

/** `realm/no-vm-context`: a custom environment class with no `getVmContext`. */
const NO_VM_CONTEXT: Record<string, DeclaredDifference> = {
  stderr: {
    golden:
      'Test environment found at "<root>/env-no-context.js" does not export a "getVmContext" method, which is mandatory from Jest 27. This method is a replacement for "runScript".',
    provino: failedToLoad(1),
    reason: `Jest refuses an environment with no getVmContext before the file runs; ${NOT_BUILT}, and Phase 7 gives it Jest's text`,
  },
}

// Every fixture is held below with its declared differences; this block holds the group complete.
describeRecorded('provino jest: the realm fixtures, against Jest 30.5.2', 'realm/', [], {
  leftOut: [...PASSING.map(([id]) => id), 'realm/no-vm-context'],
})

describe('provino jest: a file at the realm tier, against Jest 30.5.2', () => {
  for (const [id, files, captures] of PASSING) {
    it(`${id}: differs only as declared`, async () => {
      assertMatchesGolden(id, await provinoOn(id), { declared: failsToLoad(files, captures) })
    })
  }

  it('realm/no-vm-context: an environment with no getVmContext ends the run with exit code 1', async () => {
    const id = 'realm/no-vm-context'
    assertMatchesGolden(id, await provinoOn(id), { declared: NO_VM_CONTEXT })
  })
})
