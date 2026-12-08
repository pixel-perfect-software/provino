import assert from 'node:assert/strict'
import { test } from 'provino'
import { isModuleRef } from './module-ref.ts'
import { neutralPolicy } from './neutral.ts'

// The neutral policy is Provino's own (no ground truth applies), so its choices are pinned here.
// Changing one is a behaviour change for every project with no dialect: say why in the commit.
const pinned: Readonly<Record<string, unknown>> = {
  'core.hookOrder': {
    beforeAll: 'declaration',
    beforeEach: 'declaration',
    afterEach: 'reverse',
    afterAll: 'reverse',
  },
  'core.firstArg': 'context',
  'core.nameSeparator': ' > ',
  'core.allowGeneratorFns': false,
  'core.missingTestFn': 'todo',
  'core.asyncDescribe': 'throw',
  'core.nonPromiseReturn': 'fail',
  'core.callFrame': 'direct',
  'core.allowOnly': 'not-in-ci',
  'core.unawaitedAsyncAssertion': 'fail',
  'core.injectGlobals': false,
  'core.hooks.beforeAllError': 'attach-to-tests',
  'core.focus.insideSkip': 'skipped',
  'mock.resetTo': 'original-impl',
  'mock.between': {
    order: ['restore', 'reset', 'clear', 'unstubEnvs', 'unstubGlobals'],
    clear: true,
    reset: false,
    restore: true,
    unstubEnvs: true,
    unstubGlobals: true,
  },
  'timers.toFakeDefault': 'all-but-microtasks',
  // Tyler, 2026-11-23 (B27h2, speed): Node's own interop, no wrapping.
  'module.interopDefault': 'node',
  'module.factoryShape': 'namespace',
  'module.missingFactoryExport': 'throw',
  'module.rootMocksAutoApply': false,
  'module.rootMocksImporters': 'any',
  'module.rootMockKey': 'file',
  // compat: Node's module has `require`.
  'module.moduleRequire': 'own',
  // No text of its own: `@provino/mock` supplies the neutral wording for every module message code.
  'module.messages': {},
  'snapshot.header': '// Provino Snapshot v1',
  'expect.errorShape': 'assertion-error',
  // Ours: `expect(value, message)` labels a failure.
  'expect.messageArgument': true,
  // B23f: ours. An assertion made outside any test counts for no test; a shared package that patches
  // a global stays shared (speed); no extra microtask turns anywhere.
  'expect.outsideTestCounts': 'drop',
  'expect.lateAssertionCounts': 'drop',
  'expect.endOfTestChecks': 'after-teardowns',
  'expect.assertionCalls': 'per-matcher-call',
  'module.reevaluatePatchingExternals': false,
  // D262 (speed): a module reset evaluates only the project's own modules again.
  'module.resetReachesExternals': false,
  'core.boundaryTurns': {
    hookStart: 0,
    hookEnd: 0,
    fnStart: 0,
    fnEnd: 0,
    testStart: 0,
    testEnd: 0,
    assertionCountRead: 0,
    skippedTest: 0,
    suiteStart: 0,
    suiteEnd: 0,
    runStart: 0,
    retry: 0,
    retryEnd: 0,
    retryExit: 0,
  },
  'orchestrator.isolationDefault': { default: 'registry', byEnvironment: {} },
  'orchestrator.bail': { checkAfter: 'test' },
  'orchestrator.windowFileWork': 'drain-then-cancel',
  'orchestrator.nodeImmediatesAtTeardown': 'leave',
  'orchestrator.workerIdVariable': null,
  'orchestrator.windowIntrinsics': 'worker',
  // B23c: no neutral changed-files provider; the lexer reads the graph; a change to the project's
  // own inputs reruns it; a recorded graph beats a rescan (all ours).
  'orchestrator.changedFiles': null,
  'orchestrator.affected': {
    extractor: null,
    mockEdges: { dir: '__mocks__', adjacent: true, byName: false },
    invalidateAll: 'project-inputs',
    graph: 'recorded-then-static',
    conditions: 'environment',
  },
  // B28: V8 coverage goes through v8-to-istanbul (the only converter until B25's `'ast'`) and counts no calls.
  'coverage.v8Conversion': 'v8-to-istanbul',
  // B28: the native thresholds are Jest's `coverageThreshold` shape, so Jest's grouping.
  'coverage.thresholdGrouping': 'every-match',
  'coverage.globThresholdScope': 'per-file',
  'coverage.v8HitCounts': false,
  'coverage.v8Hashbang': 'kept',
  'coverage.istanbulVariable': '__coverage__',
  'coverage.thresholdMessages': {
    belowMinimum:
      'Coverage for {metric} ({actual}%) does not meet "{name}" threshold ({threshold}%)',
    aboveMaximumUncovered:
      'Uncovered count for {metric} ({actual}) exceeds {name} threshold ({threshold})',
    notFound: 'Coverage data for {path} was not found.',
  },
}

function read(path: string): unknown {
  let value: unknown = neutralPolicy
  for (const key of path.split('.')) value = (value as Readonly<Record<string, unknown>>)[key]
  return value
}

test('the pinned neutral choices hold', () => {
  for (const [path, expected] of Object.entries(pinned))
    assert.deepEqual(read(path), expected, path)
})

test('every behaviour key is an absolute ModuleRef into @provino/policy/behaviours or null', () => {
  const behaviours = [
    neutralPolicy.core.formatEachTitle,
    neutralPolicy.snapshot.key,
    neutralPolicy.orchestrator.environmentConditions,
  ]
  for (const ref of behaviours) {
    assert.ok(isModuleRef(ref))
    // D21: absolute, so a worker needs no package resolution to load it.
    assert.equal(ref.module, import.meta.resolve('@provino/policy/behaviours'))
    assert.match(ref.module, /^file:\/\//)
  }
  assert.equal(neutralPolicy.core.orderHooks, null)
  assert.equal(neutralPolicy.snapshot.resolvePath, null)
  assert.equal(neutralPolicy.expect.matcherTable, null)
})

test('it is deeply frozen', () => {
  const frozen = (value: unknown): boolean =>
    value === null ||
    typeof value !== 'object' ||
    value instanceof RegExp ||
    (Object.isFrozen(value) && Object.values(value).every(frozen))
  assert.ok(frozen(neutralPolicy))
})
