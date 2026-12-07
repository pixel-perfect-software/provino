// The evidence for the `core` and `lazy` slices (T1.7). The runtime corpus (B07) runs Provino's
// core under each value and compares with goldens recorded from both runners, so a flipped value
// that changes a run is caught there; `fixtures/policy/core-*` record what it can't tell apart.
import { equal as assertEqual } from 'node:assert'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual, stripVTControlCharacters } from 'node:util'
import { jestPolicy } from '@provino/dialect-jest/internal/dialect'
import {
  formatCollectError,
  formatTimeout,
  jestShuffle,
  shapeTestError,
} from '@provino/dialect-jest/internal/runtime'
import { vitestPolicy } from '@provino/dialect-vitest'
import { vitestShapeTestError, vitestShuffle } from '@provino/dialect-vitest/runtime'
import { neutralPolicy } from '@provino/policy'
import type { CollectErrorInfo, ShuffleFactory } from '@provino/types'
import { defaultFixturesRoot } from '../../fixture.ts'
import type { Golden } from '../../golden.ts'
import { type Claims, corpus, each, golden, own, pending } from '../evidence.ts'
import {
  capturedFile,
  errorsOf,
  hasTest,
  isJestRuntimeRef,
  observedOf,
  oneOf,
  refTo,
  statusOf,
  testOf,
  timeoutOf,
} from '../observe.ts'

/**
 * What the `globalSetup` listener of `cli/rejection-*-process-listener` heard (its `heard.txt`), or
 * `null` when it heard nothing.
 */
const heardOf = (g: Golden): string | null => observedOf(g).files?.['heard.txt'] ?? null

/** The lines of the `report.txt` `facade/test-api-shape` wrote. */
const apiReport = (g: Golden): readonly string[] => capturedFile(g, 'report.txt').split('\n')

/** The member paths of `test` and `describe` the report lists, in its order (`core.apiShape`). */
const apiShapeOf = (g: Golden): readonly string[] =>
  apiReport(g)
    .filter((line) => /^(test|describe)\./.test(line))
    .map((line) => line.slice(0, line.indexOf(':')))

/** `descriptor` when a test named `null` threw jest-util's error as the file collected, else `any`. */
const namesOf = (g: Golden): string => {
  const line = apiReport(g).find((text) => text.startsWith('collecting: test(null, fn): '))
  if (line === undefined) throw new Error(`${g.suite} (${g.runner}) has no test(null, fn) line`)
  return line.includes('Invalid first argument') ? 'descriptor' : 'any'
}

const anonymous = [() => {}][0]
const hook = { kind: 'invalid-fn', subject: 'hook' } as const

/**
 * What core finds for each call `facade/test-api-shape` makes, by the label its report gives the
 * call (the hooks' labels are matched by their prefix).
 */
const API_CALLS: Readonly<Record<string, Omit<CollectErrorInfo, 'message'>>> = {
  "it('test1')": { kind: 'missing-fn', subject: 'test', received: undefined },
  "test('test4')": { kind: 'missing-fn', subject: 'test', received: undefined },
  "test.skip('skipped')": { kind: 'missing-fn', subject: 'test', received: undefined },
  'it(anonymous function, fn)': { kind: 'invalid-name', subject: 'test', received: anonymous },
  'test(anonymous function)': { kind: 'invalid-name', subject: 'test', received: anonymous },
  'test(null, fn)': { kind: 'invalid-name', subject: 'test', received: null },
  'test({}, fn)': { kind: 'invalid-name', subject: 'test', received: {} },
  'test(true, fn)': { kind: 'invalid-name', subject: 'test', received: true },
  "it('test3', 'test3b')": { kind: 'invalid-fn', subject: 'test', received: 'test3b' },
  "test('test6', 'test6b')": { kind: 'invalid-fn', subject: 'test', received: 'test6b' },
  "describe('block')": { kind: 'missing-fn', subject: 'describe', received: undefined },
  "describe('block', 'body')": { kind: 'invalid-fn', subject: 'describe', received: 'body' },
  'describe(null)': { kind: 'missing-fn', subject: 'describe', received: undefined },
  'describe(anonymous function)': { kind: 'missing-fn', subject: 'describe', received: undefined },
  'describe(anonymous function, fn)': {
    kind: 'invalid-name',
    subject: 'describe',
    received: anonymous,
  },
  'it.todo()': { kind: 'todo-arguments', subject: 'test', received: undefined },
  "it.todo('test1', fn)": { kind: 'todo-arguments', subject: 'test', received: anonymous },
  'it.todo(anonymous function)': { kind: 'todo-arguments', subject: 'test', received: anonymous },
  'test.todo(1)': { kind: 'todo-arguments', subject: 'test', received: 1 },
}

/**
 * Whether the ref (the dialect's `core.collect.messages`) is the Jest runtime's
 * `formatCollectError` and words every argument error `facade/test-api-shape` recorded, at
 * collection and inside a running test, as Jest did: `Error: <text>`. `null` (core's words) shows
 * none of them.
 */
const collectWords = (g: Golden, value: unknown): boolean => {
  if (!isJestRuntimeRef(value, 'formatCollectError')) return false
  const lines = apiReport(g).filter((line) => /^(collecting|in a test): /.test(line))
  if (lines.length === 0) throw new Error(`${g.suite} (${g.runner}) recorded no argument error`)
  return lines.every((line) => {
    const rest = line.slice(line.indexOf(': ') + 2)
    const at = rest.indexOf(': Error: ')
    const label = rest.slice(0, at)
    const call = /^(before|after)(Each|All)\(/.test(label)
      ? { ...hook, received: label }
      : API_CALLS[label]
    if (call === undefined) throw new Error(`${g.suite}: no call is known for "${label}"`)
    return rest.slice(at + ': Error: '.length) === formatCollectError({ ...call, message: '' })
  })
}

/** The seed `cli/randomize-seed-flat` ran with (`--seed=1234`). */
const FLAT_SEED = 1234

/**
 * Whether the ref (the dialect's `core.shuffle`) is jest-circus's shuffle: `cli/randomize-seed-flat`
 * is 30 plain top-level tests, so the order Jest ran them in is the shuffle of the declared order
 * (`t01`…`t30`, which sorts as declared) under the seed. A value that is not the dialect's own
 * `jestShuffle` ref (`null` for no shuffle, a ref to another function) shows nothing of the sort.
 */
const shuffleMatches = (g: Golden, value: unknown): boolean => {
  if (!isJestRuntimeRef(value, 'jestShuffle')) return false
  const results = observedOf(g).json?.['.harness-out/jest.json'] as
    | {
        readonly testResults?: readonly {
          readonly assertionResults?: readonly { title: string }[]
        }[]
      }
    | null
    | undefined
  const ran = (results?.testResults?.[0]?.assertionResults ?? []).map((test) => test.title)
  if (ran.length !== 30) throw new Error(`${g.suite} (${g.runner}) did not run 30 tests`)
  return isDeepStrictEqual(jestShuffle(FLAT_SEED)(ran.toSorted()), ran)
}

/** The seed each `cli/vitest-shuffle-*` fixture the claim reads ran with (`--sequence.seed`). */
const VITEST_SEEDS: Readonly<Record<string, number>> = {
  'cli/vitest-shuffle-seed-42': 42,
  'cli/vitest-shuffle-seed-7': 7,
  'cli/vitest-shuffle-seed-0': 0,
  'cli/vitest-shuffle-concurrent': 42,
  'cli/vitest-shuffle-concurrent-false': 42,
  'cli/vitest-shuffle-suite-false': 42,
}

/** A suite or a test of a fixture's test file, in declaration order. */
interface Declared {
  readonly type: 'suite' | 'test'
  readonly title: string
  readonly concurrent: boolean | undefined
  /** A suite that says `{ shuffle: false }` (its own suites inherit it). */
  readonly fixed: boolean
  readonly children: Declared[]
}

/**
 * The tree a fixture's test file declares, read from its source: one `describe(...)`, `test(...)`,
 * `test.concurrent(...)` or `it(...)` call per line, nested by indentation (as the fixtures write
 * them), a `{ concurrent: false }` option read as `false`.
 */
function declaredTree(source: string): Declared[] {
  const root: Declared = {
    type: 'suite',
    title: '',
    concurrent: undefined,
    fixed: false,
    children: [],
  }
  const stack: { readonly indent: number; readonly node: Declared }[] = [{ indent: -1, node: root }]
  for (const line of source.split('\n')) {
    const call =
      /^(\s*)(describe|test|it)(\.concurrent)?\('([^']+)'(, \{ concurrent: false \})?(, \{ shuffle: false \})?/.exec(
        line,
      )
    if (call === null) continue
    const indent = (call[1] ?? '').length
    while ((stack.at(-1)?.indent ?? -1) >= indent) stack.pop()
    const type = call[2] === 'describe' ? 'suite' : 'test'
    const concurrent = call[3] !== undefined ? true : call[5] !== undefined ? false : undefined
    const parent = stack.at(-1)?.node
    const fixed = call[6] !== undefined || parent?.fixed === true
    const node: Declared = { type, title: call[4] as string, concurrent, fixed, children: [] }
    parent?.children.push(node)
    if (type === 'suite') stack.push({ indent, node })
  }
  return root.children
}

/** The titles a tree's tests run in when each suite's children are put in the shuffle's order. */
function shuffledRun(
  children: readonly Declared[],
  shuffle: ReturnType<ShuffleFactory>,
  fixed = false,
): string[] {
  return (fixed ? [...children] : shuffle([...children])).flatMap((node) =>
    node.type === 'test' ? [node.title] : shuffledRun(node.children, shuffle, node.fixed),
  )
}

/**
 * Whether the ref (the dialect's `core.shuffle`) is Vitest's shuffle: a `cli/vitest-shuffle-*` fixture
 * ran its test files under a seed, one worker, each test appending `<file> … <title>` to `order.txt`
 * after a `load <file>` line. The tree each file's source declares, with each suite's children put in
 * the ref's order and walked as a runner walks them, gives the titles in the order they ran.
 * `null`, or a ref to another function, shows nothing of the sort.
 */
const vitestShuffleMatches = (g: Golden, value: unknown): boolean => {
  if (!refTo('@provino/dialect-vitest/runtime', 'vitestShuffle')(value)) return false
  const seed = VITEST_SEEDS[g.suite]
  const order = observedOf(g).files?.['order.txt']
  if (seed === undefined || order === undefined || order === null) {
    throw new Error(`${g.suite} (${g.runner}) has no seed or recorded order.txt`)
  }
  const dir = path.join(defaultFixturesRoot(), g.suite)
  const shuffle = vitestShuffle(seed)
  const recorded = new Map<string, string[]>()
  let current: string[] = []
  for (const line of order.split('\n').filter((entry) => entry !== '')) {
    const loaded = /^load (\S+)$/.exec(line)
    if (loaded === null) {
      current.push(line.split(' ').at(-1) as string)
      continue
    }
    current = []
    recorded.set(loaded[1] as string, current)
  }
  if (recorded.size === 0) throw new Error(`${g.suite}: no file loaded`)
  return [...recorded].every(([name, titles]) =>
    isDeepStrictEqual(
      shuffledRun(declaredTree(readFileSync(path.join(dir, `${name}.test.ts`), 'utf8')), shuffle),
      titles,
    ),
  )
}

/**
 * Whether the ref (the dialect's `core.shapeTestError`) is what turns a failed `node:assert` call
 * into Jest's text: it is the dialect's own `shapeTestError` ref, and what that function makes of a
 * real `assert.equal(1, 2)` failure is the error `cli/node-assert` recorded for its `equal` test, up
 * to its stack frames (`null`, or a ref to another function, leaves Node's own text).
 */
const nodeAssertMatches = (g: Golden, value: unknown): boolean => {
  if (!isJestRuntimeRef(value, 'shapeTestError')) return false
  // The golden's message is the failure text up to its stack frames.
  const [recorded] = errorsOf(g, 'equal')
  if (recorded === undefined) throw new Error(`${g.suite} (${g.runner}) recorded no failure`)
  let thrown: unknown
  try {
    assertEqual(1, 2)
  } catch (error) {
    thrown = error
  }
  const shaped = shapeTestError(thrown, { expand: false }) as { readonly message: string }
  // Colour is the terminal's and FORCE_COLOR's, not the claim's: compare the plain text.
  return (
    stripVTControlCharacters(shaped.message).split(/\n\s+at /)[0] ===
    stripVTControlCharacters(recorded)
  )
}

/**
 * Whether the ref (the Vitest dialect's `core.shapeTestError`) gives a failure the diff Vitest's
 * runner prints: it is the dialect's own `vitestShapeTestError` ref, and what it makes of an
 * `AssertionError` holding `actual: 1, expected: 2` carries the `diff` the golden recorded for
 * `toBe number labels Expected and Received` (`expect(1).toBe(2)`). `null` leaves no diff.
 */
const vitestDiffMatches = (g: Golden, value: unknown): boolean => {
  if (!refTo('@provino/dialect-vitest/runtime', 'vitestShapeTestError')(value)) return false
  const recorded = testOf(g, 'toBe', 'toBe number labels Expected and Received').errors[0]?.diff
  if (recorded === undefined) throw new Error(`${g.suite} (${g.runner}) recorded no diff`)
  const thrown = Object.assign(new Error('expected 1 to be 2 // Object.is equality'), {
    name: 'AssertionError',
    showDiff: true,
    actual: 1,
    expected: 2,
  })
  const shaped = vitestShapeTestError(thrown) as { readonly diff?: unknown }
  return typeof shaped.diff === 'string' && stripVTControlCharacters(shaped.diff) === recorded
}

/**
 * Whether the ref (the dialect's `core.timeouts.message`) words a timeout as the golden's Jest
 * did: `formatTimeout` called with what timed out, the golden's timeout and whether the function
 * takes `done` gives the text of the test's first error, which the harness converted to
 * `Error: <text>`, then the cause it appends. `null` (core's own words), or a ref to another
 * function, shows nothing of the sort.
 */
const timeoutWords =
  (subject: 'test' | 'hook', done: boolean, ...titles: readonly string[]) =>
  (g: Golden, value: unknown): boolean => {
    if (!isJestRuntimeRef(value, 'formatTimeout')) return false
    const [message] = errorsOf(g, ...titles)
    const ms = timeoutOf(g, ...titles)
    if (message === undefined || ms === null) {
      throw new Error(`${g.suite} (${g.runner}) recorded no timeout for ${titles.join(' > ')}`)
    }
    const recorded = message.slice('Error: '.length, message.indexOf('\n\n[cause]'))
    return formatTimeout({ subject, ms, done }) === recorded
  }

/** Whether a test that fails every attempt reports the first attempt's error (`core-retry`). */
const keptByRetryGolden = golden('core-retry', {
  read: (g) => errorsOf(g, 'fails every attempt').includes('Error: attempt 1'),
})

const hookOrder = (...fixtures: readonly string[]) => [
  golden('core-hooks'),
  corpus('runtime', ...fixtures.map((name) => `runtime/${name}`)),
]

/** What a todo test ended as: `todo`, or `passed` when it ran as an empty test. */
function todoOf(g: Golden, ...titles: readonly string[]): 'todo' | 'empty-test' {
  const status = statusOf(g, ...titles)
  return oneOf(status, [
    ['todo', status === 'todo'],
    ['empty-test', status === 'passed'],
  ])
}

export const coreClaims: Claims = {
  'core.hookOrder.beforeAll': hookOrder('hook-order', 'hook-failures-before-all'),
  'core.hookOrder.beforeEach': hookOrder('hook-order', 'hook-failures'),
  'core.hookOrder.afterEach': hookOrder('hook-order'),
  'core.hookOrder.afterAll': hookOrder('hook-order', 'hook-failures-after-all'),
  'core.eachHooksForConcurrent': corpus('runtime', 'runtime/concurrent-grouping'),
  'core.firstArg': each(golden('core-test-fn'), [
    golden('core-test-fn'),
    corpus('runtime', 'runtime/test-callbacks'),
  ]),
  'core.allowGeneratorFns': golden('core-test-fn'),
  'core.timeouts.test': golden('core-timeouts', {
    read: (g) =>
      timeoutOf(g, ...(g.runner === 'jest' ? [] : ['timeouts']), 'a test over the default timeout'),
  }),
  'core.timeouts.hook': golden('core-timeouts', {
    read: (g) =>
      timeoutOf(
        g,
        ...(g.runner === 'jest' ? [] : ['timeouts']),
        'a hook over the default timeout',
        't',
      ),
  }),
  'core.timeouts.teardown': each(
    own(
      'packages/dialect-jest/src/dialect.test.ts',
      'timeouts.teardown',
      5000,
      'Jest has no teardowns of its own to bound (a hook returns no cleanup, hookReturnsCleanup is false); the value bounds the ones Provino adds, such as lazy teardowns',
    ),
    // A cleanup a beforeEach returns runs under the hook timeout: it fails at 10000 ms.
    golden('core-timeouts', {
      read: (g) => timeoutOf(g, 'timeouts', 'a cleanup over the hook timeout', 't'),
    }),
  ),
  // The words of a test's and a hook's timeout, from the recordings of Jest 30.5.2: `thrown:
  // "Exceeded timeout of <ms> ms for a <test|hook>[ while waiting for `done()` to be called].` and
  // its advice. Vitest's text is core's (`Test timed out in 5000ms.`): the neutral `null` stands.
  'core.timeouts.message': each(
    [
      golden('core-timeouts', {
        matches: timeoutWords('test', false, 'a test over the default timeout'),
      }),
      golden('core-timeouts', {
        matches: timeoutWords('hook', false, 'a hook over the default timeout', 't'),
      }),
      golden('runtime/done-callback', {
        matches: timeoutWords('test', true, 'done never called'),
      }),
      golden('runtime/done-hooks', {
        matches: timeoutWords('hook', true, 'a hook that never calls done', 'inside'),
      }),
    ],
    own(
      'packages/dialect-vitest/src/dialect.test.ts',
      'core.timeouts.message',
      null,
      'Vitest words a timeout as core does, so the neutral `null` stands',
    ),
  ),
  'core.timeouts.catchSyncOverrun': corpus('runtime', 'runtime/timeouts'),
  // Both runners bound a test and a hook by the timeout it names (a third argument of 50 ms):
  // `ignore` lets them run on. A Jest config naming jest-light-runner gets `ignore` from the config
  // reader, held to `cli/light-runner-explicit-timeout` by provino's jest-light-runner.test.ts.
  'core.timeouts.perCall': corpus('runtime', 'runtime/timeouts'),
  'core.timeouts.zero': golden('core-timeouts', {
    // A test given 0 that runs past 5000 ms: failed at the default, or passed with no deadline.
    read: (g) => {
      const status = statusOf(
        g,
        ...(g.runner === 'jest' ? [] : ['timeouts']),
        'a test with a timeout of 0',
      )
      return oneOf(status, [
        ['default', status === 'failed'],
        ['none', status === 'passed'],
      ])
    },
  }),
  'core.nameSeparator': golden('core-test-fn'),
  'core.testNamePatternFlags': golden('core-name-pattern', {
    // `-t Upper`: the lower-case name runs only under a case-insensitive match.
    read: (g) => {
      const status = statusOf(g, 'upper case')
      return oneOf(status, [
        ['i', status === 'passed'],
        ['', status === 'skipped'],
      ])
    },
  }),
  'core.missingTestFn': corpus('runtime', 'runtime/collection-missing-fn'),
  'core.asyncDescribe': corpus('runtime', 'runtime/collection-async-describe'),
  'core.nonPromiseReturn': golden('core-test-fn', {
    read: (g) => {
      const status = statusOf(g, 'a function that returns a value')
      return oneOf(status, [
        ['fail', status === 'failed'],
        ['ignore', status === 'passed'],
      ])
    },
  }),
  // Each stack a test or hook captures shows jest-circus's `new Promise (<anonymous>)` frame, and a
  // generator test's first step co's too. Vitest 5.0.5 has executor frames of its own (one below a
  // hook, two below a test), a shape neither value gives, so its value stays the neutral one.
  'core.callFrame': each(
    corpus('runtime', 'runtime/promise-executor-frame'),
    pending(
      'T11.16',
      "Vitest's executor frames (one below a hook, two below a test) aren't a value of this key",
    ),
  ),
  // The ref flips to the neutral formatter (`flip.ts` `REF_FLIPS`): the runtime corpus titles every
  // .each test through the dialect's formatter and compares it with the runner's own title, so the
  // neutral one fails it. Not listed: the fixtures whose cases a title formatted one row at a time
  // cannot reach yet (a mixed table, a tagged template with a % in its title: Jest; a null row in
  // `.for`: Vitest), which wait for core to hand the formatter the table.
  'core.formatEachTitle': each(
    corpus(
      'runtime',
      'runtime/each-tokens',
      'runtime/each-placeholder-counts',
      'runtime/each-objects',
      'runtime/each-templates',
      'runtime/each-template-syntax',
      'runtime/each-describe',
      'runtime/each-truncate',
      'runtime/each-values',
      'runtime/each-json-bigint',
    ),
    corpus(
      'runtime',
      'runtime/each-tokens',
      'runtime/each-placeholder-counts',
      'runtime/each-objects',
      'runtime/each-mixed-rows',
      'runtime/each-templates',
      'runtime/each-template-percent',
      'runtime/each-describe',
      'runtime/each-truncate',
      'runtime/each-values',
      'runtime/each-for',
    ),
  ),
  // Jest's `test` and `describe` are a finite tree (`facade/test-api-shape`: the members walked with
  // `Object.keys`); Vitest's chain is core's own, not recorded here.
  'core.apiShape': each(
    golden('facade/test-api-shape', { read: apiShapeOf }),
    own(
      'packages/core/src/collector/arguments.test.ts',
      'apiShape',
      null,
      "Vitest's chain is core's own (every modifier gives the whole API again): the neutral null stands",
    ),
  ),
  'core.eachTitleTruncate': each(golden('core-test-fn'), [
    golden('core-test-fn'),
    golden('defaults', { case: 'core.eachTitleTruncate' }),
  ]),
  'core.retry.timing': [golden('core-retry'), corpus('runtime', 'runtime/retry-order')],
  // Vitest 5.0.5 never calls a function `retry.condition` and retries every failure; flipping to
  // `call` makes core ask the function, which the recorded trace doesn't show. Jest has no
  // condition, so its value is the neutral one and a core test pins what each value does.
  'core.retry.functionCondition': each(
    own(
      'packages/core/src/executor/retry-timing.test.ts',
      'functionCondition',
      'call',
      'Jest has no retry condition, so nothing reads the value; it is the neutral `call`, which core calls the function under',
    ),
    corpus('runtime', 'runtime/retry-condition-function'),
  ),
  // The text after the test's name in the warning for an ignored function condition: Provino's own,
  // so a test pins each dialect's. Jest has no condition to warn about and keeps the neutral text.
  'core.retry.functionConditionWarning': each(
    own(
      'packages/dialect-jest/src/dialect.test.ts',
      'functionConditionWarning',
      neutralPolicy.core.retry.functionConditionWarning,
      'Jest has no retry condition, so nothing warns; the value is the neutral text',
    ),
    own(
      'packages/dialect-vitest/src/dialect.test.ts',
      'functionConditionWarning',
      vitestPolicy.core?.retry?.functionConditionWarning,
      "Provino's own warning, which names the runner whose outcome the dialect keeps (D7)",
    ),
  ),
  // Whether the errors of a retried attempt stay on the result. Jest drops them from its output
  // unless `logErrorsBeforeRetry` is set (a file sets it with `DefaultRetry.keepEarlierErrors`).
  'core.retry.keepEarlierErrors': each(
    [
      keptByRetryGolden,
      golden('core-retry-log', {
        read: (g) => {
          const shown = String(g.observed?.stderr)
          if (!shown.includes('first attempt (logErrorsBeforeRetry)')) {
            return 'the option set on purpose was not logged either'
          }
          return shown.includes('first attempt (default options)')
        },
      }),
      corpus('runtime', 'runtime/retry-order'),
    ],
    [keptByRetryGolden, corpus('runtime', 'runtime/retry-order')],
  ),
  'core.allowOnly': corpus('runtime', 'runtime/only-scope'),
  'core.maxConcurrency': [corpus('runtime', 'runtime/concurrent-limit'), golden('defaults')],
  'core.unawaitedAsyncAssertion': golden('expect/policies/unawaited-async', {
    // An unawaited `resolves` that would pass, still pending when the test ends.
    read: (g) => {
      const status = statusOf(g, 'unawaited async assertions', 'unawaited resolves that would pass')
      return oneOf(status, [
        ['ignore', status === 'passed'],
        ['fail', status === 'failed'],
      ])
    },
  }),
  'core.hookReturnsCleanup': corpus('runtime', 'runtime/hook-teardowns'),
  'core.injectGlobals': golden('defaults'),
  // The text a call to the context throws: Vitest's context is a function that throws it, Jest has
  // no context and so no text (`runtime/done-callback`, B17a).
  'core.doneDeprecatedMessage': golden('runtime/done-callback', {
    read: (g) => {
      const hit = errorsOf(g, 'done called synchronously').find((message) =>
        message.includes('callback is deprecated'),
      )
      return hit === undefined ? null : hit.replace(/^Error: /, '')
    },
  }),
  // How the runtime prints a value in the messages it builds. Jest's is pretty-format at depth 3
  // (the corpus compares the `done` errors' text, so the neutral printer fails it); Vitest builds
  // none of those messages, so its value is Provino's neutral one (the dialect's test pins it).
  'core.formatValue': each(
    corpus('runtime', 'runtime/done-callback'),
    own(
      'packages/dialect-vitest/src/dialect.test.ts',
      'formatValue',
      neutralPolicy.core.formatValue,
      'Vitest has no `done` and ignores a returned value, so nothing prints a value',
    ),
  ),
  'core.collect.describeBody': corpus('runtime', 'runtime/describe-body'),
  'core.collect.describeReturnValue': corpus('runtime', 'runtime/collection-describe-return-value'),
  'core.collect.lateRegistration': corpus('runtime', 'runtime/collection-test-after-start'),
  'core.collect.emptyDescribe': corpus(
    'runtime',
    'runtime/collection-describe-hooks-only',
    'runtime/collection-describe-empty',
  ),
  'core.collect.nestedInTest': corpus('runtime', 'runtime/collection-nested-test'),
  'core.collect.todoWithFn': corpus('runtime', 'runtime/collection-todo-with-fn'),
  // A test named `null`, `{}`, `true` or an anonymous function throws jest-util's
  // `convertDescriptorToString` error, as the file collects and inside a test
  // (`facade/test-api-shape`). Vitest's names aren't recorded: core's own rule stands.
  'core.collect.names': each(
    golden('facade/test-api-shape', { read: namesOf }),
    own(
      'packages/core/src/collector/arguments.test.ts',
      'collect.names',
      'any',
      "Vitest's name rule is not recorded: core's own, which takes any value, stands",
    ),
  ),
  // jest-circus's words for each argument error, recorded at collection and inside a test.
  'core.collect.messages': each(
    golden('facade/test-api-shape', { matches: collectWords }),
    own(
      'packages/core/src/collector/arguments.test.ts',
      'collect.messages',
      null,
      "Vitest's argument errors are not recorded: core's own words stand",
    ),
  ),
  // A `test.todo` is reported `todo` (its body never runs), not `passed`. A Jest config naming
  // jest-light-runner gets `empty-test` from the config reader, held to `cli/light-runner-todo` by
  // provino's jest-light-runner.test.ts.
  'core.collect.todo': each(
    golden('cli/report-todo-only', { read: (g) => todoOf(g, 'later') }),
    golden('cli/vitest-custom-reporter', { read: (g) => todoOf(g, 'suite a', 'todo') }),
  ),
  'core.collect.eachTableError': golden('core-outcomes', {
    // An empty table: one failing test under the raw title, or nothing at all.
    read: (g) =>
      hasTest(g, 'an empty table %s')
        ? oneOf(statusOf(g, 'an empty table %s'), [
            ['failing-test', statusOf(g, 'an empty table %s') === 'failed'],
          ])
        : 'lenient',
  }),
  'core.hooks.afterError': corpus('runtime', 'runtime/hook-failures'),
  'core.hooks.beforeAllError': corpus('runtime', 'runtime/hook-failures'),
  // The runtime corpus can't tell Vitest's apart: no fixture there has hooks under a failing
  // beforeAll whose effect a golden shows.
  'core.hooks.nestedHooksAfterBeforeAllError': each(
    [golden('core-hooks'), corpus('runtime', 'runtime/hook-failures')],
    golden('core-hooks'),
  ),
  'core.hooks.afterAllError': corpus('runtime', 'runtime/hook-failures-after-all'),
  'core.hooks.timeoutCountsTestTimeout': corpus('runtime', 'runtime/timeouts'),
  'core.hooks.skippedBlock': corpus('runtime', 'runtime/collection-describe-hooks-only'),
  'core.concurrency.grouping': corpus('runtime', 'runtime/concurrent-grouping'),
  'core.concurrency.limitHooks': each(
    // Core reads it for every hook and test body (`executor.ts` builds its limiters from it), so
    // it isn't inert, and no runtime-corpus run tells the values apart.
    pending(
      'D47',
      "no fixture tells it apart: jest-circus 30.5.2 runs no each-hook for a concurrent test (utils.ts L142-L147, getEachHooksForTest), runs beforeAll and afterAll outside the describe's p-limit (run.ts L258 and L379, against L353), and awaits each describe's concurrent group before its next child (run.ts L340-L366), so no hook ever runs beside a limited body",
    ),
    pending(
      'D47',
      'no fixture tells it apart: a concurrent test runs its own hooks inside its slot, so the peak is the same either way',
    ),
  ),
  'core.errors.lateErrors': golden('core-late-error', {
    // The first test's timer throws while the second runs: the first test fails, or every test
    // passes and the run fails.
    read: (g) =>
      oneOf(g.observed, [
        ['fail-owner', statusOf(g, 'leaves a throwing timer behind') === 'failed'],
        [
          'report-run',
          statusOf(g, 'leaves a throwing timer behind') === 'passed' &&
            statusOf(g, 'is running when it fires') === 'passed' &&
            g.observed?.exitCode === 1,
        ],
      ]),
  }),
  'core.errors.processListeners': each(
    [
      // A `globalSetup`'s `unhandledRejection` listener on the process that runs the tests. Three
      // tests leave rejections Node reports only after the run: the listener has them and no test
      // fails (`per-file`), or the runtime, still listening, charges them to their tests.
      golden('cli/rejection-after-run-process-listener', {
        read: (g) =>
          oneOf(g.observed, [
            ['per-file', g.observed?.exitCode === 0 && heardOf(g) !== null],
            ['alongside', statusOf(g, 'leaves a chain that rejects 5 turns later') === 'failed'],
          ]),
      }),
      // A rejection Node reports while the file runs: the listener was taken off the process for
      // the file and never hears it (`per-file`), or it hears it beside the runtime.
      golden('cli/rejection-during-run-process-listener', {
        read: (g) =>
          oneOf(heardOf(g), [
            ['per-file', heardOf(g) === null],
            ['alongside', heardOf(g) !== null],
          ]),
      }),
    ],
    pending(
      'T11.16',
      "Vitest's worker keeps its listeners beside the process's own; not recorded: the neutral value stands",
    ),
  ),
  'core.errors.waitForUnhandledRejections': each(
    // Jest's default: circus waits no macrotask, so the rejections an all-promise file left are
    // reported after the run, and the process's own listener hears them; with the wait (the
    // option on, `cli/rejection-wait-for-unhandled-rejections`) circus charges them while it
    // listens and the listener hears none.
    golden('cli/rejection-after-run-process-listener', {
      read: (g) =>
        oneOf(heardOf(g), [
          [false, heardOf(g) !== null],
          [true, heardOf(g) === null],
        ]),
    }),
    pending('T11.16', 'Vitest has no waitForUnhandledRejections option: the neutral value stands'),
  ),
  'core.errors.hasAssertionsWhenFailed': golden('core-outcomes', {
    // A test that throws before any assertion: does `hasAssertions` add its own error?
    read: (g) => {
      const errors = errorsOf(g, 'throws before any assertion')
      return oneOf(errors, [
        ['skip', errors.length === 1],
        ['check', errors.length === 2],
      ])
    },
  }),
  'core.focus.scope': golden('core-focus', {
    // A test.only inside describe.skip: does the test outside still run?
    read: (g) => {
      const status = statusOf(g, 'a test outside the skipped describe with a test.only')
      return oneOf(status, [
        ['file', status === 'passed'],
        ['suite', status === 'skipped'],
      ])
    },
  }),
  'core.focus.insideSkip': golden('core-focus', {
    // A describe.only inside describe.skip: does its test run?
    read: (g) => {
      const status = statusOf(
        g,
        'skipped describe',
        'only describe inside it',
        'a test with no mode',
      )
      return oneOf(status, [
        ['runs', status === 'passed'],
        ['skipped', status === 'skipped' || status === 'notRun'],
      ])
    },
  }),
  'core.status.todoUnderSkip': golden('core-outcomes', {
    read: (g) => {
      const status = statusOf(g, 'a skipped describe', 'a todo inside it')
      return oneOf(status, [
        ['skipped', status === 'skipped'],
        ['todo', status === 'todo'],
      ])
    },
  }),
  'core.status.expectFail': golden('core-outcomes', {
    // A .failing/.fails test whose body passes and whose beforeEach throws.
    read: (g) => {
      const status = statusOf(
        g,
        'a beforeEach that throws',
        'an expected failure whose body passes',
      )
      return oneOf(status, [
        ['body', status === 'failed'],
        ['attempt', status === 'passed'],
      ])
    },
  }),
  'core.locationFrame': golden('core-location', {
    // The helper's `test` call is at 9:5 in helper.ts; the helper call is at 3:1 in the test file.
    read: (g) => {
      const location = testOf(g, 'registered by a helper').location
      return oneOf(location, [
        ['caller', location?.line === 9 && location.column === 5],
        ['test-file', location?.line === 3 && location.column === 1],
      ])
    },
  }),
  // Jest's `--randomize --seed`: the order of 30 tests under a seed is what jest-circus's shuffle
  // gives (`cli/randomize-seed-flat`); `null`, the neutral value, shuffles nothing, so it fails.
  // Vitest's `--sequence.shuffle --sequence.seed`: the order one file's suites and tests ran in under
  // a seed is what Vitest's shuffle (its own generator, suites before or after tests) gives for each
  // suite's children (`cli/vitest-shuffle-seed-42`).
  'core.shuffle': each(
    golden('cli/randomize-seed-flat', { matches: shuffleMatches }),
    Object.keys(VITEST_SEEDS).map((fixture) => golden(fixture, { matches: vitestShuffleMatches })),
  ),
  // A test that fails with `node:assert` reads as jest-circus's `formatNodeAssertErrors` has it
  // (`cli/node-assert`); `null`, the neutral value, leaves Node's `AssertionError [ERR_ASSERTION]`.
  'core.shapeTestError': each(
    golden('cli/node-assert', { matches: nodeAssertMatches }),
    // Vitest's runner gives a failure the diff `processError` makes: the ref's shaping of an
    // `expect(1).toBe(2)`-shaped error is the diff `expect/messages/equality` recorded for it.
    golden('expect/messages/equality', { matches: vitestDiffMatches }),
  ),
  'core.orderHooks': own(
    'packages/core/src/executor/executor.test.ts',
    'orderHooks',
    null,
    "Provino's escape hatch for an order no HookOrder names; null hands the order to hookOrder",
  ),
  // The turns a promise chain gets between two functions (`runtime/microtask-turns`, under node and
  // jsdom): each trace line is the count from one function's end to the next one's start, the sum
  // of the boundaries passed, so a turn more at any one of them changes a line. The recordings give
  // the sums (hookEnd + hookStart = 21, fnEnd + hookStart = 20, hookEnd + testEnd + testStart +
  // hookStart = 67, …), not where each turn sits: the split follows jest-circus's code, one
  // dispatch of 7 turns before a hook or a test's function.
  // One claim per leaf, never one for the group: a group claim's golden would vouch for every leaf
  // under it. Each is held to the recording that shows its boundary: the runtime corpus runs core
  // against the golden, so a flipped value changes a trace line.
  ...Object.fromEntries(
    (
      [
        ['hookStart', ['runtime/microtask-turns', 'runtime/microtask-turns-jsdom']],
        ['hookEnd', ['runtime/microtask-turns', 'runtime/microtask-turns-jsdom']],
        ['fnStart', ['runtime/microtask-turns', 'runtime/microtask-turns-jsdom']],
        ['fnEnd', ['runtime/microtask-turns', 'runtime/microtask-turns-jsdom']],
        ['testStart', ['runtime/microtask-turns', 'runtime/microtask-turns-jsdom']],
        ['testEnd', ['runtime/microtask-turns', 'runtime/microtask-turns-jsdom']],
        ['skippedTest', ['runtime/microtask-turns-skipped']],
        ['suiteStart', ['runtime/microtask-turns-describe']],
        ['suiteEnd', ['runtime/microtask-turns-describe']],
        [
          'runStart',
          ['runtime/microtask-turns-run-start', 'runtime/microtask-turns-run-start-test'],
        ],
        ['retry', ['runtime/microtask-turns-retry']],
        ['retryEnd', ['runtime/microtask-turns-retry']],
        ['retryExit', ['runtime/microtask-turns-retry']],
      ] as const
    ).map(([key, fixtures]) => [
      `core.boundaryTurns.${key}`,
      each(
        corpus('runtime', ...fixtures),
        pending('T11.16', "Vitest's turns aren't recorded: the neutral 0s stand"),
      ),
    ]),
  ),
  // Where an attempt's passing-assertion count closes, as turns into `testEnd`: Jest reads
  // `numPassingAsserts` in its adapter's `test_done` handler, after the event's first two. In
  // `expect/policies/assertion-count-window` a chain of n hops after a sync body asserts on the
  // (n + 1)th turn after the body returned, and the count closes on turn `fnEnd` + this value, so
  // the longest chain the golden counts in its own test gives it. The expect policy corpus runs the
  // fixture through core with the worker's wiring and catches the value turned off
  // (`count-unread`); `provino`'s `jest-microtask-turns.test.ts` holds it and its `env/` twin
  // through the bin, in band and forked.
  'core.boundaryTurns.assertionCountRead': each(
    golden('expect/policies/assertion-count-window', {
      read: (g) => {
        const fnEnd = jestPolicy.core?.boundaryTurns?.fnEnd ?? 0
        const counted = g.files
          .flatMap((file) => file.tests)
          .filter(
            (test) =>
              test.id.path[0] === 'sync body' &&
              test.id.path.at(-1)?.startsWith('chain ') === true &&
              test.passingAssertions === 1,
          )
          .map((test) => Number(test.id.path.at(-1)?.slice('chain '.length)))
        return Math.max(...counted) + 1 - fnEnd
      },
    }),
    pending('T11.16', "Vitest's turns aren't recorded: the neutral 0 stands"),
  ),
  // Whether `test` has `extend` and `override`: Jest 30.5.2's has neither, Vitest 5.0.5's both
  // (`runtime/fixture-extend-api` traces `typeof test.extend`); the other fixtures fail without them.
  'core.definitions.extendApi': corpus(
    'runtime',
    'runtime/fixture-extend-api',
    'runtime/fixture-object',
    'runtime/fixture-override-reads-parent',
  ),
  // A plain suite hook whose first parameter is an object pattern: Vitest refuses it
  // (`runtime/fixture-suite-hook-access`: the hook fails and its tests don't run), core passes the
  // suite there otherwise. Jest's hooks get no context (`firstArg: 'done-if-arity'`), so core never
  // reads the key under its policy: the neutral value stands.
  'core.definitions.plainSuiteHook': each(
    own(
      'packages/core/src/definitions/definitions.test.ts',
      'definitions.plainSuiteHook',
      'pass-suite',
      "Jest passes a suite hook no context, so the key is not read under Jest's firstArg: the neutral value stands",
    ),
    corpus('runtime', 'runtime/fixture-suite-hook-access'),
  ),
  // Vitest words a fixture error with its own classes (`runtime/fixture-parse-error`, its texts
  // compared); the neutral `null` (core's words) fails it. Jest has no fixtures to word.
  'core.definitions.messages': each(
    own(
      'packages/core/src/definitions/definitions.test.ts',
      'definitions.messages',
      null,
      'Jest has no test.extend (core.definitions.extendApi is absent), so there is no fixture error to word: the neutral null stands',
    ),
    corpus(
      'runtime',
      'runtime/fixture-parse-error',
      'runtime/fixture-cycle',
      'runtime/fixture-error-scope-conflict',
      'runtime/fixture-error-auto-conflict',
      'runtime/fixture-error-unknown-scope',
      'runtime/fixture-error-scope-in-describe',
      'runtime/fixture-error-unknown-dependency',
      'runtime/fixture-error-self-without-parent',
      'runtime/fixture-error-narrower-dependency',
    ),
  ),
}

export const lazyClaims: Claims = {
  'lazy.readInBeforeAll': each(
    own(
      'packages/dialect-jest/src/dialect.test.ts',
      'readInBeforeAll',
      'error',
      "Provino's lazy variables are its own API, so the value is ours: a test-scoped value read in a suite hook is `LAZY_SCOPE`, as under the neutral policy",
    ),
    own(
      'packages/dialect-vitest/src/dialect.test.ts',
      'readInBeforeAll',
      'error',
      "Provino's lazy variables are its own API, so the value is ours: a test-scoped value read in a suite hook is `LAZY_SCOPE`, as under the neutral policy",
    ),
  ),
}
