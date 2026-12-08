import assert from 'node:assert/strict'
import { isAbsolute } from 'node:path'
import {
  createBehaviourLoader,
  diffPolicy,
  isModuleRef,
  neutralPolicy,
  resolvePolicy,
  serializePolicy,
} from '@provino/policy'
import type { DependencyExtractor, Policy } from '@provino/types'
import { test } from 'provino'
import { jestDialect, jestPolicy } from './dialect.ts'
import { jestExpectPolicy } from './expect-policy.ts'
import { jestMockPolicy } from './mock-policy.ts'

const resolved = resolvePolicy(jestPolicy)

test('the dialect is Jest 30.5, with the policy this package exports', () => {
  assert.equal(jestDialect.name, 'jest')
  assert.equal(jestDialect.version, '30.5')
  assert.equal(jestDialect.policy, jestPolicy)
  assert.equal(jestPolicy.expect, jestExpectPolicy)
  assert.equal(jestPolicy.mock, jestMockPolicy)
})

// `pretty-format` is the one formatter `ExpectPolicy.valueFormatter` allows, so T1.7 claims the
// value as Provino's own, pinned here.
test('the value formatter is pretty-format, the one the type allows', () => {
  assert.equal(resolved.expect.valueFormatter, 'pretty-format')
})

// Jest 30.5 calls a `.snap` file with Jest 29's guide link outdated; Provino reads it (D249, DV242),
// so T1.7 claims `snapshot.legacyHeaders` as Provino's own, pinned here. The read itself is held by
// `provino`'s `jest29-leftovers.test.ts`.
test('legacyHeaders is Jest 29`s header, the one Jest 30 changed the guide link of', () => {
  assert.deepEqual(resolved.snapshot.legacyHeaders, ['// Jest Snapshot v1, https://goo.gl/fbAQLP'])
})

// Jest has no teardowns of its own to bound (a hook returns no cleanup), so `timeouts.teardown` is
// Provino's: the hook timeout, for the teardowns Provino adds (lazy ones). T1.7 claims it as own.
test('the teardown timeout is Provino`s own: 5000 ms, the hook timeout', () => {
  assert.equal(resolved.core.timeouts.teardown, 5000)
  assert.equal(resolved.core.timeouts.teardown, resolved.core.timeouts.hook)
})

// Lazy variables are Provino's own API, so `lazy.readInBeforeAll` is Provino's: a test-scoped value
// read in a suite hook is `LAZY_SCOPE`, as under the neutral policy. T1.7 claims it as own.
test('readInBeforeAll is Provino`s own: a test-scoped read in a suite hook is an error', () => {
  assert.equal(resolved.lazy.readInBeforeAll, 'error')
  assert.equal(resolved.lazy.readInBeforeAll, neutralPolicy.lazy.readInBeforeAll)
})

test('the mock slice is whole, so no `mock.*` key is left at the neutral value', () => {
  assert.deepEqual(Object.keys(jestMockPolicy).sort(), Object.keys(neutralPolicy.mock).sort())
  assert.deepEqual(
    Object.keys(jestMockPolicy.between).sort(),
    Object.keys(neutralPolicy.mock.between).sort(),
  )
  assert.equal(resolved.mock.newCall, 'apply')
  assert.deepEqual(resolved.mock.messages, jestMockPolicy.messages)
})

test('the mock messages are jest-mock`s, with the two placeholders the engine fills', () => {
  const messages = jestMockPolicy.messages
  assert.equal(messages['spy-primitive'], 'Cannot use spyOn on a primitive value; {type} given')
  assert.equal(
    messages['spy-not-a-function-primitive'],
    "Cannot spy on the `{key}` property because it is not a function; {type} given instead. If you are trying to mock a property, use `jest.replaceProperty(object, '{key}', value)` instead.",
  )
  for (const code of [
    'spy-no-key',
    'spy-missing',
    'spy-not-a-function',
    'spy-not-configurable',
    'spy-no-access-type',
    'replace-primitive',
    'replace-no-key',
    'replace-missing',
    'replace-not-configurable',
    'replace-getter',
    'replace-setter',
    'replace-function',
  ]) {
    assert.equal(typeof messages[code], 'string', code)
  }
})

test('the divergences from the neutral policy are Jest`s', () => {
  const rows = diffPolicy(neutralPolicy, resolved)
  const row = (path: string) => rows.find((candidate) => candidate.path === path)
  assert.deepEqual(row('core.hookOrder.afterEach'), {
    path: 'core.hookOrder.afterEach',
    a: 'reverse',
    b: 'declaration',
  })
  assert.deepEqual(row('core.nameSeparator'), { path: 'core.nameSeparator', a: ' > ', b: ' ' })
  assert.deepEqual(row('core.injectGlobals'), { path: 'core.injectGlobals', a: false, b: true })
  assert.deepEqual(row('mock.resetTo'), { path: 'mock.resetTo', a: 'original-impl', b: 'empty' })
  assert.deepEqual(row('mock.between.order'), {
    path: 'mock.between.order',
    a: ['restore', 'reset', 'clear', 'unstubEnvs', 'unstubGlobals'],
    b: ['clear', 'reset', 'restore'],
  })
  assert.deepEqual(row('timers.loopLimit'), { path: 'timers.loopLimit', a: 10000, b: 100000 })
  assert.deepEqual(row('module.factoryShape'), {
    path: 'module.factoryShape',
    a: 'namespace',
    b: 'module-value',
  })
  assert.deepEqual(row('snapshot.header'), {
    path: 'snapshot.header',
    a: '// Provino Snapshot v1',
    b: '// Jest Snapshot v1, https://jestjs.io/docs/snapshot-testing',
  })
  assert.deepEqual(row('orchestrator.bail.checkAfter'), {
    path: 'orchestrator.bail.checkAfter',
    a: 'test',
    b: 'file',
  })
  assert.deepEqual(row('report.displaySeparator'), {
    path: 'report.displaySeparator',
    a: ' > ',
    b: ' › ',
  })
  assert.deepEqual(row('expect.matcherNamespace'), {
    path: 'expect.matcherNamespace',
    a: 'provino',
    b: 'jest',
  })
  // D212 (B28): the neutral policy took Jest's threshold grouping, so this key no longer diverges.
  assert.equal(row('coverage.thresholdGrouping'), undefined)
  assert.equal(resolved.coverage.thresholdGrouping, 'every-match')
})

// B23f Phase 1: the values; `reevaluatePatchingExternals` is recorded (Phase 3), the others are
// research values (pending B23f-counts and -turns) until their lanes replace the comment with a claim.
// B27h2: the neutral policy moved to Node interop; the Jest dialect keeps Babel interop, set explicitly.
test('interopDefault: Jest keeps Babel interop while the neutral policy uses Node interop', () => {
  assert.equal(neutralPolicy.module.interopDefault, 'node')
  assert.equal(jestPolicy.module?.interopDefault, 'babel')
  assert.equal(resolved.module.interopDefault, 'babel')
})

test('the B23f keys: per-file patching externals, counts carried to the next test, #114`s turns', () => {
  assert.equal(resolved.module.reevaluatePatchingExternals, true)
  assert.equal(neutralPolicy.module.reevaluatePatchingExternals, false)
  assert.equal(resolved.expect.outsideTestCounts, 'next-test')
  assert.equal(neutralPolicy.expect.outsideTestCounts, 'drop')
  assert.equal(resolved.expect.lateAssertionCounts, 'running-test')
  assert.equal(neutralPolicy.expect.lateAssertionCounts, 'drop')
  // B31: the count and its checks close 2 turns into test_done, where circus's adapter reads them.
  assert.equal(resolved.expect.endOfTestChecks, 'count-close')
  assert.equal(neutralPolicy.expect.endOfTestChecks, 'after-teardowns')
  const turns = resolved.core.boundaryTurns
  assert.deepEqual(
    [
      turns.skippedTest,
      turns.suiteStart,
      turns.suiteEnd,
      turns.runStart,
      turns.retry,
      turns.retryEnd,
      turns.retryExit,
      turns.assertionCountRead,
    ],
    [18, 7, 9, 14, 7, 9, 1, 2],
  )
})

test('the module slice: a missing export reads undefined, and the registry texts are Jest`s', () => {
  assert.equal(resolved.module.missingFactoryExport, 'undefined')
  assert.equal(
    resolved.module.mockValueOwner,
    'module-registry',
    'mod-reregister: Jest keeps the value',
  )
  assert.equal(neutralPolicy.module.mockValueOwner, 'registration')
  // Provino's own key (B28): Jest's factories are synchronous, so the sync path keeps its refusal.
  assert.equal(resolved.module.syncMocks, 'refuse')
  assert.equal(neutralPolicy.module.syncMocks, 'settle')
  // Provino's own key: Jest maps an asset with moduleNameMapper, so the failure stays (D7).
  assert.equal(resolved.module.assetImports, 'off')
  // Provino's own key: jest-runtime's registry is the module runner's; only a config naming
  // jest-light-runner turns engine to native (the config reader's to-neutral.test.ts).
  assert.equal(resolved.module.engine, 'runner')
  assert.deepEqual(resolved.module.messages, {
    'module-missing':
      "Cannot find module '{specifier}' from '{from}'\n\nTo mock a module that does not exist on disk, pass `{virtual: true}` in the mock options. See https://jestjs.io/docs/jest-object#jestmockmodulename-factory-options",
    'unmock-module-missing': "Cannot find module '{specifier}' from '{from}'",
    'automock-no-metadata':
      'Failed to get mock metadata: {id}\n\nSee: https://jestjs.io/docs/manual-mocks#content',
    'nested-isolation': '{caller} cannot be nested inside another {caller} or {other}.',
    // The loader's: babel-jest throws a transform error as `<file>: <message>` (mod-factory-out-of-scope).
    'transform-failed': '{file}: {message}',
    // The loader's: jest-resolve's not-found text (mod-root-package-uninstalled).
    'module-not-found': "Cannot find module '{specifier}' from '{from}'",
    // The loader's: jest-runtime's require.resolve miss with paths (resolve/require-resolve-paths).
    'resolve-paths-not-found':
      "Cannot resolve module '{specifier}' from paths [{paths}] from {importer}",
    // The loader's: jest-runtime's require.resolve.paths texts (resolve/require-resolve-paths).
    'resolve-paths-name-missing':
      'The first argument to require.resolve.paths must be a string. Received null or undefined.',
    'resolve-paths-name-empty':
      'The first argument to require.resolve.paths must not be the empty string.',
    // The loader's: jest-runtime's module.register text (module/module-builtin-class).
    'module-hooks-unsupported':
      "module.{name}() is not supported in Jest: the hooks would attach to the module loader running Jest itself, not to the sandboxed require/import used by test code, and would stay registered for every later test file in this worker. Use Jest's own customization points (transform, resolver, moduleNameMapper) instead.",
    // The loader's: jest-runtime's untransformed ES module text (cli/transform-node-modules-ignored).
    'require-esm':
      'Must use import to load ES Module: {path}\n\nThe file contains ESM syntax (import/export) that could not be executed as CommonJS. Either:\n  - Configure a transform (e.g. babel-jest) that compiles this file to CommonJS (see https://jestjs.io/docs/code-transformation)\n  - If the file is in "node_modules", allow it to be transformed by adjusting "transformIgnorePatterns" (see https://jestjs.io/docs/configuration#transformignorepatterns-arraystring)\n  - Use Node v24.9+ where Jest supports require(esm) natively (see https://jestjs.io/docs/ecmascript-modules#require-of-esm)',
  })
})

test('the name-mapper miss text is a ref to the runtime export (mapperMiss)', async () => {
  const ref = resolved.module.mapperMiss
  assert.deepEqual(ref, {
    module: import.meta.resolve('@provino/dialect-jest/internal/runtime'),
    export: 'formatMapperMiss',
  })
  assert.equal(typeof (await createBehaviourLoader().load(ref as never)), 'function')
})

test('a failing global hook is reported by the leaf entry, not the worker’s whole runtime (globalSetup.failure)', async () => {
  const ref = resolved.orchestrator.globalSetup.failure
  assert.deepEqual(ref, {
    module: import.meta.resolve('@provino/dialect-jest/internal/global-setup'),
    export: 'globalSetupFailure',
  })
  assert.notEqual(
    (ref as { module: string }).module,
    import.meta.resolve('@provino/dialect-jest/internal/runtime'),
    'the coordinator loads this one: ./runtime costs about 57 ms before the first worker',
  )
  const failure = await createBehaviourLoader().load(ref as never)
  assert.equal(typeof failure, 'function')
  assert.equal(
    (failure as (thrown: unknown, context: { hook: string; path: string }) => Error)('x', {
      hook: 'globalTeardown',
      path: '/p.ts',
    }).message,
    'Jest: Got error running globalTeardown - /p.ts, reason: "x"',
  )
})

test('every module gets its own jest, built by the runtime factory, whether or not globals are injected', async () => {
  const scope = jestDialect.moduleScope
  assert.ok(scope !== undefined)
  assert.deepEqual(scope.names, ['jest'])
  assert.match(scope.factory.module, /^file:\/\/\//, 'absolute (D21)')
  assert.equal(scope.factory.export, 'jestModuleScope')
  const factory = await createBehaviourLoader().load(scope.factory)
  assert.equal(typeof factory, 'function')
})

test('values that equal the neutral ones are not divergences', () => {
  const paths = new Set(diffPolicy(neutralPolicy, resolved).map((row) => row.path))
  for (const path of [
    // Jest has no `retry.condition`, so it keeps the neutral `call`.
    'core.retry.functionCondition',
    'core.retry.functionConditionWarning',
    'core.maxConcurrency',
    'snapshot.dirName',
    'orchestrator.unhandledErrors',
    'orchestrator.isolationDefault.default',
    'orchestrator.envDefault',
  ]) {
    assert.equal(paths.has(path), false, path)
  }
})

test('nodeImmediatesAtTeardown is drain: a file’s late Node immediates run before its globals go back', () => {
  assert.equal(resolved.orchestrator.nodeImmediatesAtTeardown, 'drain')
})

test('windowFileWork is outlives-file: the dialect cancels a window file’s timers itself (#227)', () => {
  assert.equal(resolved.orchestrator.windowFileWork, 'outlives-file')
})

test('windowIntrinsics is worker: a jsdom node ends in the test’s Object, as in Jest (recorded: env/realm-instanceof)', () => {
  assert.equal(resolved.orchestrator.windowIntrinsics, 'worker')
})

test('the default isolation tier is registry (DECISIONS D6), the DOM environments included (D207)', () => {
  assert.deepEqual(resolved.orchestrator.isolationDefault, {
    default: 'registry',
    byEnvironment: {},
  })
})

test('the policy serializes: every behaviour key is a module ref', () => {
  const serialized = serializePolicy(resolved)
  assert.deepEqual(structuredClone(serialized), serialized)
  const matcherTable = serialized.expect.matcherTable
  assert.ok(matcherTable !== null && isModuleRef(matcherTable))
  assert.equal(matcherTable.export, 'jestExpectTable')
  assert.ok(isModuleRef(serialized.core.formatEachTitle))
})

test('every behaviour ref is absolute, so a worker imports it as it is (D21)', () => {
  const refs: Array<readonly [path: string, module: string]> = []
  const collect = (value: unknown, path: string): void => {
    if (isModuleRef(value)) refs.push([path, value.module])
    else if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      for (const [key, child] of Object.entries(value)) collect(child, `${path}.${key}`)
    }
  }
  collect(serializePolicy(resolved), 'policy')
  assert.ok(jestDialect.globals !== undefined)
  refs.push(['globals', jestDialect.globals.factory.module])
  // The matcher table, the three the neutral policy supplies, and the globals factory.
  assert.ok(refs.length >= 5, refs.map(([path]) => path).join(', '))
  for (const [path, module] of refs) {
    assert.ok(isAbsolute(module) || module.startsWith('file:'), `${path} is ${module}`)
  }
})

/** The leaf values of a policy: the paths a layer can set (`mock.messages`, `module.messages` and `byEnvironment` are open records). */
function leafPaths(value: unknown, path = ''): string[] {
  const leaf =
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    value instanceof RegExp ||
    isModuleRef(value) ||
    path === 'mock.messages' ||
    path === 'module.messages' ||
    path === 'orchestrator.isolationDefault.byEnvironment'
  if (leaf) return [path]
  return Object.entries(value).flatMap(([key, child]) =>
    leafPaths(child, path === '' ? key : `${path}.${key}`),
  )
}

test('the keys the dialect leaves to the neutral policy are the ones listed in dialect.ts', () => {
  const all = leafPaths(neutralPolicy satisfies Policy)
  const set = new Set(leafPaths(jestPolicy))
  assert.deepEqual(
    all.filter((path) => !set.has(path)).sort(),
    [
      'core.orderHooks',
      'core.retry.functionConditionWarning',
      'snapshot.serializers',
      'snapshot.resolvePath',
      'orchestrator.isolationDefault.byEnvironment',
    ].sort(),
  )
  assert.deepEqual(
    [...set].filter((path) => !all.includes(path)),
    [],
    'the dialect sets no key the policy does not have',
  )
})

test('the inline snapshot writer ref loads (B23d B1)', async () => {
  const ref = resolvePolicy(jestPolicy).snapshot.inline.writer
  assert.ok(ref !== null && typeof ref !== 'function')
  const factory = await createBehaviourLoader().load(ref)
  assert.equal(typeof factory(), 'function')
})

test('Jest’s changed-file and affected-test keys are refs into the coordinator leaf, with Jest’s selection rules (B23c)', async () => {
  const leaf = import.meta.resolve('@provino/dialect-jest/internal/affected')
  const { orchestrator } = resolved
  assert.deepEqual(orchestrator.changedFiles, { module: leaf, export: 'jestChangedFiles' })
  assert.deepEqual(orchestrator.affected.extractor, {
    module: leaf,
    export: 'jestDependencyExtractor',
  })
  assert.deepEqual(orchestrator.affected.mockEdges, {
    dir: '__mocks__',
    adjacent: true,
    byName: true,
  })
  assert.equal(orchestrator.affected.invalidateAll, 'none')
  assert.equal(orchestrator.affected.graph, 'static')
  assert.equal(orchestrator.affected.conditions, 'none')
  // The refs load to the leaf's working functions (Phase 5), not its Phase 1 stubs: the provider
  // answers for no roots with no repository, and the factory's extractor reads haste's edges.
  const provider = await createBehaviourLoader().load(orchestrator.changedFiles as never)
  assert.equal(typeof provider, 'function')
  assert.deepEqual(
    await (provider as (options: { roots: string[] }) => Promise<unknown>)({ roots: [] }),
    { changedFiles: [], repos: { git: [], hg: [], sl: [] } },
  )
  const factory = await createBehaviourLoader().load(orchestrator.affected.extractor as never)
  assert.equal(typeof factory, 'function')
  const extractor = (factory as () => DependencyExtractor)()
  assert.equal(typeof extractor.extract, 'function')
  assert.deepEqual(
    [
      ...extractor.extract(
        "// require('./commented')\nrequire('./a')\njest.requireActual('./b')\n",
        '/x.ts',
        () => new Set(),
      ),
    ],
    ['./a', './b'],
  )
})
