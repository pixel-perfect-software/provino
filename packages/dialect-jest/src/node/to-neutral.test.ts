// The reader end to end: find → load → resolve → toNeutral, then `@provino/config`'s
// `resolveNeutralProject` with `jestNodeDialect`. Checks what each Jest key becomes in the neutral
// project, that nothing in it is a `RegExp` or a function and every path is absolute, that keys read
// but not applied yet warn naming their task, and that the project resolves to a worker config.
import assert from 'node:assert/strict'
import { mkdirSync, symlinkSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { resolveNeutralProject } from '@provino/config'
import { resolvePolicy } from '@provino/policy'
import { afterAll, test } from 'provino'
import { createJestConfigReader, jestNodeDialect } from './index.ts'
import { oracleRequireResolve, removeTree, type Tree, writeTree } from './internal/test-support.ts'
import { jestProjectToNeutral, neutralEnvironmentName } from './to-neutral.ts'
import type { JestProjectConfig } from './types.ts'

/** The built-in `node` environment, as the tests' `env.js` supplies it. */
const nodeEnvironments = (root: string) => ({
  node: { module: join(root, 'env.js'), export: 'env' },
})

const trees: string[] = []
afterAll(() => {
  for (const tree of trees) removeTree(tree)
})

function tree(files: Tree): string {
  const root = writeTree(files)
  trees.push(root)
  return root
}

async function readNeutral(root: string) {
  const reader = createJestConfigReader({
    cwd: root,
    requireResolve: oracleRequireResolve,
    seed: 0,
  })
  const source = await reader.find(root)
  assert.ok(source !== undefined)
  const raw = await reader.load(source)
  const resolved = await reader.resolve(raw, source)
  const neutral = reader.toNeutral(resolved.value)
  return { source, resolved, neutral }
}

/** Every string in a value, with its path, and whether a RegExp or function is anywhere. */
function walk(value: unknown, path: string, out: { strings: [string, string][]; bad: string[] }) {
  if (typeof value === 'string') out.strings.push([path, value])
  else if (typeof value === 'function' || value instanceof RegExp) out.bad.push(path)
  else if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) walk(item, `${path}[${i}]`, out)
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) walk(item, `${path}.${key}`, out)
  }
}

test('a plain config: discovery, setup files, environment and policy keys', async () => {
  const root = tree({
    'jest.config.js': `module.exports = {
  displayName: 'unit',
  roots: ['<rootDir>/src'],
  testMatch: ['**/*.spec.ts'],
  testPathIgnorePatterns: ['/node_modules/', '<rootDir>/dist/'],
  modulePathIgnorePatterns: ['<rootDir>/build'],
  moduleFileExtensions: ['ts', 'js'],
  setupFiles: ['<rootDir>/before.js'],
  setupFilesAfterEnv: ['<rootDir>/after.js'],
  testEnvironment: 'node',
  testEnvironmentOptions: { customExportConditions: ['node'] },
  testTimeout: 1234,
  clearMocks: true,
  injectGlobals: false,
  slowTestThreshold: 2,
  passWithNoTests: true,
}
`,
    'src/x.txt': '',
    'before.js': '',
    'after.js': '',
  })
  const { neutral } = await readNeutral(root)
  assert.equal(neutral.value.length, 1)
  const [project] = neutral.value
  assert.ok(project !== undefined)
  assert.equal(project.name, 'unit')
  assert.equal(project.rootDir, root)
  assert.deepEqual(project.discovery, {
    roots: [join(root, 'src')],
    extensions: ['ts', 'js'],
    includePatterns: { kind: 'glob', patterns: ['**/*.spec.ts'] },
    excludePatterns: ['/node_modules/', `${root}/dist/`],
    crawlIgnorePatterns: [`${root}/build`],
  })
  assert.deepEqual(project.setupFiles, [join(root, 'before.js')])
  assert.deepEqual(project.setupFilesAfterEnv, [join(root, 'after.js')])
  assert.equal(project.environment.name, 'node')
  // One shape for every environment: the options live under `projectConfig`; no `module` for `node`.
  assert.equal('module' in project.environment.options, false)
  assert.deepEqual(
    (project.environment.options.projectConfig as { testEnvironmentOptions: unknown })
      .testEnvironmentOptions,
    { customExportConditions: ['node'] },
  )
  const policy = resolvePolicy(project.policy)
  assert.equal(policy.core.timeouts.test, 1234)
  assert.equal(policy.core.injectGlobals, false)
  assert.equal(policy.mock.between.clear, true)
  assert.equal(policy.orchestrator.slowTestThresholdMs, 2000)
  assert.equal(policy.orchestrator.passWithNoTests, true)
  // The default babel-jest transform and the node environment are not warnings.
  assert.deepEqual(neutral.diagnostics, [])
})

test('testFailureExitCode is what a failed run and an unhandled error exit with', async () => {
  const root = tree({ 'jest.config.js': 'module.exports = { testFailureExitCode: 7 }\n' })
  const [project] = (await readNeutral(root)).neutral.value
  assert.ok(project !== undefined)
  const policy = resolvePolicy(project.policy)
  assert.equal(policy.orchestrator.exitCodes.failure, 7)
  assert.equal(policy.orchestrator.exitCodes.unhandled, 7)
  // The codes for no tests and for a refused command line are not that config's.
  assert.equal(policy.orchestrator.exitCodes.noTests, 1)
})

// `jestAdapterInit.ts` L79-L81: `if (globalConfig.testTimeout) state.testTimeout = ...`, so the
// circus state a `handleTestEvent` reads holds the project's timeout from `setup` on.
test("testTimeout reaches the environment's globalConfig; Jest's default and 0 leave it out", async () => {
  const globalOf = async (config: string): Promise<Record<string, unknown>> => {
    const [project] = (await readNeutral(tree({ 'jest.config.js': config }))).neutral.value
    assert.ok(project !== undefined)
    return project.environment.options.globalConfig as Record<string, unknown>
  }
  assert.equal((await globalOf('module.exports = { testTimeout: 1234 }\n')).testTimeout, 1234)
  assert.equal('testTimeout' in (await globalOf('module.exports = { testTimeout: 0 }\n')), false)
  assert.equal('testTimeout' in (await globalOf('module.exports = {}\n')), false)
})

test('a cache directory inside the root is not crawled, as jest-runtime builds the ignore pattern', async () => {
  const root = tree({
    'jest.config.js':
      "module.exports = { cacheDirectory: '<rootDir>/.cache/jest', modulePathIgnorePatterns: ['<rootDir>/build'] }\n",
  })
  const [project] = (await readNeutral(root)).neutral.value
  assert.deepEqual(project?.discovery.crawlIgnorePatterns, [`${root}/build`, `${root}/.cache/jest`])
  // The default cache directory is in the temp directory: nothing to ignore.
  const plain = tree({ 'jest.config.js': 'module.exports = {}\n' })
  const [other] = (await readNeutral(plain)).neutral.value
  assert.deepEqual(other?.discovery.crawlIgnorePatterns, [])
})

test('testRegex becomes regex include patterns', async () => {
  const root = tree({ 'jest.config.js': "module.exports = { testRegex: ['\\\\.t\\\\.js$'] }\n" })
  const [project] = (await readNeutral(root)).neutral.value
  assert.deepEqual(project?.discovery.includePatterns, { kind: 'regex', patterns: ['\\.t\\.js$'] })
})

test('snapshotSerializers and snapshotFormat go to the snapshot policy, and warn about nothing', async () => {
  const root = tree({
    'jest.config.js': `module.exports = {
  snapshotSerializers: ['<rootDir>/first.js', '<rootDir>/second.js'],
  snapshotFormat: { escapeString: true, indent: 4, maxDepth: 3 },
}
`,
    'first.js': '',
    'second.js': '',
  })
  const { neutral } = await readNeutral(root)
  const [project] = neutral.value
  const { inline, ...rest } = project?.policy.snapshot ?? {}
  assert.deepEqual(rest, {
    serializers: [join(root, 'first.js'), join(root, 'second.js')],
    format: { escapeString: true, printBasicPrototype: false, extra: { indent: 4, maxDepth: 3 } },
  })
  // The default `prettierPath` (B23d B1): Prettier as Jest's install finds it, absolute.
  assert.match(String(inline?.prettierPath), /[\\/]prettier[\\/]index\.cjs$/)
  assert.deepEqual(neutral.diagnostics, [])
})

test('prettierPath: an explicit null stays null, a path resolves, and snapshotResolver is carried (B23d B1)', async () => {
  const root = tree({
    'jest.config.js': `module.exports = { prettierPath: null, snapshotResolver: '<rootDir>/resolver.js' }\n`,
    'resolver.js': '',
  })
  const { neutral } = await readNeutral(root)
  const [project] = neutral.value
  assert.equal(project?.policy.snapshot?.inline?.prettierPath, null)
  assert.equal(project?.snapshotResolver, join(root, 'resolver.js'))
  // No "not applied" warning for the resolver any more.
  assert.deepEqual(neutral.diagnostics, [])
})

test('dependencyExtractor and watchPathIgnorePatterns are carried, and watchman warns about nothing (B23c)', async () => {
  const root = tree({
    'jest.config.js': `module.exports = { dependencyExtractor: '<rootDir>/extractor.js', watchPathIgnorePatterns: ['/fixtures/'], watchman: true }\n`,
    'extractor.js': 'module.exports = { extract: () => [] }\n',
    'env.js': 'export const env = {}\n',
  })
  const { neutral } = await readNeutral(root)
  const [project] = neutral.value
  assert.ok(project !== undefined)
  assert.deepEqual(project.affected, {
    extractor: { module: join(root, 'extractor.js'), export: 'default' },
  })
  assert.deepEqual(project.watch, { ignorePatterns: ['/fixtures/'] })
  assert.deepEqual(neutral.diagnostics, [])
  // The resolved project keeps the extractor for the coordinator's affected-test selection; the
  // watch patterns stay on the neutral project for the watch driver (B23c Phase 8).
  const resolveIt = (from: typeof project) =>
    resolveNeutralProject(from, {
      dialect: jestNodeDialect,
      environments: nodeEnvironments(root),
      ci: false,
    })
  assert.deepEqual((await resolveIt(project)).affected, {
    extractor: { module: join(root, 'extractor.js'), export: 'default' },
  })
  // Watch patterns alone leave `affected` out.
  const { affected: _dropped, ...watchOnly } = project
  assert.equal((await resolveIt(watchOnly)).affected, undefined)
})

test('no RegExp or function, and every path absolute', async () => {
  const root = tree({
    'jest.config.js': `module.exports = {
  transform: { '\\\\.ts$': ['<rootDir>/t.js', { fn: () => 1, keep: 'yes', re: /x/ }] },
  moduleNameMapper: { '^a$': ['<rootDir>/a', '<rootDir>/b'], '^c$': '<rootDir>/c' },
  snapshotSerializers: ['<rootDir>/s.js'],
  testEnvironmentOptions: { now: () => 0 },
}
`,
    't.js': '',
    's.js': '',
  })
  const { neutral } = await readNeutral(root)
  const [project] = neutral.value
  assert.ok(project !== undefined)
  const found = { strings: [] as [string, string][], bad: [] as string[] }
  walk(project, 'project', found)
  assert.deepEqual(found.bad, [])
  assert.deepEqual(project.aliases, [
    { pattern: '^a$', targets: [join(root, 'a'), join(root, 'b')] },
    { pattern: '^c$', targets: [join(root, 'c')] },
  ])
  assert.deepEqual(project.transforms, [
    { pattern: '\\.ts$', module: join(root, 't.js'), options: { keep: 'yes' } },
  ])
  for (const key of [
    'rootDir',
    'setupFiles',
    'setupFilesAfterEnv',
    'snapshotSerializers',
    'roots',
  ]) {
    for (const [path, value] of found.strings.filter(([p]) => p.includes(`.${key}`))) {
      assert.ok(isAbsolute(value), `${path}: ${value}`)
    }
  }
  const codes = neutral.diagnostics.map((d) => `${d.code} ${d.key}`)
  // A function in a transformer's options is left out without a word (the test below).
  assert.ok(!codes.includes('JEST_CONFIG_NOT_SERIALIZABLE transform["\\.ts$"].fn'))
  assert.ok(codes.includes('JEST_CONFIG_NOT_SERIALIZABLE transform["\\.ts$"].re'))
  assert.ok(codes.includes('JEST_CONFIG_NOT_SERIALIZABLE testEnvironmentOptions.now'))
})

test('a function in a transformer’s options is left out of the worker’s copy without a warning; any other value that is no JSON still warns', async () => {
  // next/jest's transformer options carry build hooks (`compilerOptions.runAfterProductionCompile`)
  // that a test never calls, and Jest prints nothing for them, so neither do we. A function
  // anywhere else (`testEnvironmentOptions`), and any other value that is no JSON, is still named.
  const root = tree({
    'jest.config.js': `module.exports = {
  transform: { '\\\\.ts$': ['<rootDir>/t.js', {
    keep: 'yes',
    compilerOptions: { runAfterProductionCompile: async () => {}, keep: 1 },
    pattern: /x/,
    list: [() => 1],
  }] },
  testEnvironmentOptions: { now: () => 0 },
}
`,
    't.js': '',
  })
  const { neutral } = await readNeutral(root)
  const [project] = neutral.value
  assert.deepEqual(project?.transforms[0]?.options, {
    keep: 'yes',
    compilerOptions: { keep: 1 },
    list: [null],
  })
  assert.deepEqual(
    neutral.diagnostics.map((d) => `${d.code} ${d.key}`),
    [
      'JEST_CONFIG_NOT_SERIALIZABLE testEnvironmentOptions.now',
      'JEST_CONFIG_NOT_SERIALIZABLE transform["\\.ts$"].pattern',
      'JEST_CONFIG_NOT_SERIALIZABLE transform["\\.ts$"].list[0]',
    ],
  )
})

test('keys read but not applied yet warn (gap 9)', async () => {
  const root = tree({
    'node_modules/jest-environment-jsdom/package.json': '{ "name": "jest-environment-jsdom" }\n',
    'node_modules/jest-environment-jsdom/index.js': 'module.exports = class {}\n',
    'jest.config.js': `module.exports = {
  testEnvironment: 'jsdom',
  transform: { '\\\\.ts$': '<rootDir>/t.js' },
  moduleNameMapper: { '^a$': 'b' },
  fakeTimers: { enableGlobally: true },
}
`,
    't.js': '',
  })
  const { neutral } = await readNeutral(root)
  const messages = neutral.diagnostics.map((d) => d.message)
  // T3.8 applies `transform`: it is no longer a warning.
  assert.ok(!messages.some((m) => m.startsWith('Jest config key "transform"')))
  // T3.3 applies the mapper, so it no longer warns, and the resolver keys reach the neutral project.
  assert.ok(!messages.some((m) => m.startsWith('Jest config key "moduleNameMapper"')))
  assert.deepEqual(neutral.value[0]?.aliases, [{ pattern: '^a$', targets: ['b'] }])
  assert.deepEqual(neutral.value[0]?.resolution?.moduleDirectories, ['node_modules'])
  // D44: jsdom is the project's own environment class, run through the adapter, so it no longer warns.
  assert.ok(!messages.some((m) => m.startsWith('Jest config key "testEnvironment"')))
  // `fakeTimers` applies through @provino/timers, so it no longer warns (T4.9).
  assert.ok(!messages.some((m) => m.startsWith('Jest config key "fakeTimers"')))
  const environment = neutral.value[0]?.environment
  assert.match(environment?.name ?? '', /jest-environment-jsdom/)
  assert.equal(environment?.options.module, environment?.name)
})

/** A tree whose config names `runner`, with jest-light-runner's two entries installed. */
function lightRunnerTree(config: string): string {
  return tree({
    'node_modules/jest-light-runner/package.json':
      '{ "name": "jest-light-runner", "type": "module", "exports": { ".": "./src/index.js", "./child-process": "./src/child-process.js" } }\n',
    'node_modules/jest-light-runner/src/index.js': '',
    'node_modules/jest-light-runner/src/child-process.js': '',
    'node_modules/jest-runner-groups/package.json': '{ "name": "jest-runner-groups" }\n',
    'node_modules/jest-runner-groups/index.js': '',
    'node_modules/jest-environment-jsdom/package.json': '{ "name": "jest-environment-jsdom" }\n',
    'node_modules/jest-environment-jsdom/index.js': 'module.exports = class {}\n',
    't.js': '',
    'jest.config.js': `module.exports = ${config}\n`,
  })
}

test('runner: jest-light-runner and its child-process entry import natively, in one module cache, with no deadline, and ignore testEnvironment', async () => {
  for (const runner of ['jest-light-runner', 'jest-light-runner/child-process']) {
    const root = lightRunnerTree(
      `{ runner: '${runner}', testTimeout: 50, testEnvironment: 'jsdom', testEnvironmentOptions: { customExportConditions: ['development'] }, transform: { '\\\\.ts$': '<rootDir>/t.js' } }`,
    )
    const { neutral } = await readNeutral(root)
    assert.deepEqual(neutral.diagnostics, [], runner)
    const project = neutral.value[0]
    assert.ok(project !== undefined)
    assert.equal(project.environment.name, 'node', runner)
    assert.deepEqual(project.transforms, [], runner)
    const policy = resolvePolicy(project.policy)
    assert.equal(policy.module.engine, 'native', runner)
    assert.equal(policy.core.timeouts.test, 0, runner)
    assert.equal(policy.core.timeouts.hook, 0, runner)
    assert.equal(policy.core.timeouts.perCall, 'ignore', runner)
    assert.deepEqual(policy.orchestrator.isolationDefault, { default: 'none', byEnvironment: {} })
    assert.equal(policy.orchestrator.processObject, 'shared', runner)
    assert.equal(policy.orchestrator.console, 'pass-through', runner)
    assert.equal(policy.core.collect.todo, 'empty-test', runner)
    assert.equal(policy.report.skippedSuite, 'one-result', runner)
    // The light runner never walks into a skipped describe, so a focused child of one never runs.
    assert.equal(neutral.value[0]?.policy?.core?.focus?.insideSkip, 'skipped', runner)
  }
})

test("Jest's default runner keeps the module runner and the config's timeout", async () => {
  const root = lightRunnerTree('{ testTimeout: 50 }')
  const { neutral } = await readNeutral(root)
  assert.deepEqual(neutral.diagnostics, [])
  const policy = resolvePolicy(neutral.value[0]?.policy ?? {})
  assert.equal(policy.module.engine, 'runner')
  assert.equal(policy.core.timeouts.test, 50)
  assert.equal(policy.core.timeouts.perCall, 'apply')
  assert.equal(policy.orchestrator.processObject, 'per-file')
  assert.equal(policy.orchestrator.console, 'capture')
  assert.equal(policy.core.collect.todo, 'todo')
  assert.equal(policy.report.skippedSuite, 'each-test')
  assert.equal(neutral.value[0]?.policy?.core?.focus, undefined)
})

test('any other runner is an error that names it and points at the compatibility page', async () => {
  const root = lightRunnerTree("{ runner: 'groups' }")
  const { neutral } = await readNeutral(root)
  const [only, ...rest] = neutral.diagnostics
  assert.deepEqual(rest, [])
  assert.equal(only?.level, 'error')
  assert.equal(only?.code, 'JEST_CONFIG_UNSUPPORTED')
  assert.equal(only?.key, 'runner')
  assert.match(only?.message ?? '', /jest-runner-groups[\\/]index\.js" is not supported/)
  assert.match(only?.message ?? '', /wiki\/compatibility\.md/)
})

test('every key the reader reads and nothing applies warns, only when the project sets it', async () => {
  const root = lightRunnerTree(`{
  runner: ['jest-light-runner', { runtime: 'child_process' }],
  automock: true,
  resetModules: true,
  unmockedModulePathPatterns: ['shared'],
  errorOnDeprecated: true,
  sandboxInjectedGlobals: ['Math'],
}`)
  const { neutral } = await readNeutral(root)
  assert.deepEqual(
    neutral.diagnostics.map((d) => `${d.level} ${d.code} ${d.key}`),
    [
      'warning JEST_CONFIG_NOT_APPLIED automock',
      'warning JEST_CONFIG_NOT_APPLIED resetModules',
      'warning JEST_CONFIG_NOT_APPLIED unmockedModulePathPatterns',
      'warning JEST_CONFIG_NOT_APPLIED errorOnDeprecated',
      'warning JEST_CONFIG_NOT_APPLIED sandboxInjectedGlobals',
      'warning JEST_CONFIG_NOT_APPLIED runnerOptions',
    ],
  )
  // jest-light-runner has no module registry: nothing reaches the module policy but its own.
  assert.equal(neutral.value[0]?.policy.module?.automock, undefined)
  assert.equal(neutral.value[0]?.policy.module?.unmockedPathPatterns, undefined)
  // The same keys at Jest's defaults say nothing.
  const quiet = await readNeutral(lightRunnerTree('{ automock: false, resetModules: false }'))
  assert.deepEqual(quiet.neutral.diagnostics, [])
})

test('globalSetup and globalTeardown reach the neutral project with the two configs a hook is called with (T9.15)', async () => {
  const root = tree({
    'jest.config.js': `module.exports = {
  globalSetup: '<rootDir>/setup.js',
  globalTeardown: './teardown.js',
  testMatch: ['**/*.spec.ts'],
}
`,
    'setup.js': '',
    'teardown.js': '',
  })
  const { neutral, resolved } = await readNeutral(root)
  const [project] = neutral.value
  assert.deepEqual(project?.globalSetup, [join(root, 'setup.js')])
  assert.deepEqual(project?.globalTeardown, [join(root, 'teardown.js')])
  // It is applied now: no "not applied" warning for either key.
  assert.ok(!neutral.diagnostics.some((d) => /globalS|globalT/.test(d.message)))
  const args = project?.globalSetupArgs
  assert.ok(args !== undefined)
  assert.equal(Reflect.get(args.globalConfig, 'rootDir'), root)
  assert.equal(Reflect.get(args.projectConfig, 'rootDir'), root)
  assert.deepEqual(Reflect.get(args.projectConfig, 'testMatch'), ['**/*.spec.ts'])
  // The project's config is Jest's own normalized object, not a copy of it.
  assert.equal(args.projectConfig, resolved.value.configs[0])
})

test('a hook is called with the configs as they are: nothing is lost to JSON, and the run’s global config is built once (T9.15)', async () => {
  const root = tree({
    'jest.config.js': `module.exports = {
  globalSetup: '<rootDir>/setup.js',
  projects: ['<rootDir>/one', '<rootDir>/two'],
}
`,
    'setup.js': '',
    'one/jest.config.js': `module.exports = {
  displayName: 'one',
  transform: { '\\\\.ts$': ['<rootDir>/t.js', { fn: () => 1, keep: 'yes' }] },
}
`,
    'one/t.js': '',
    'two/jest.config.js': "module.exports = { displayName: 'two' }\n",
  })
  const { neutral, resolved } = await readNeutral(root)
  const [one, two] = neutral.value
  assert.ok(one?.globalSetupArgs !== undefined && two?.globalSetupArgs !== undefined)
  // A function in a transformer's options reaches the hook, and no warning says it was left out.
  const transform = Reflect.get(one.globalSetupArgs.projectConfig, 'transform') as [
    string,
    string,
    { fn(): number; keep: string },
  ][]
  assert.equal(transform[0]?.[2].fn(), 1)
  assert.ok(!neutral.diagnostics.some((d) => /^(projectConfig|globalConfig)/.test(d.key ?? '')))
  assert.ok(
    !neutral.diagnostics.some(
      (d) => d.code === 'JEST_CONFIG_NOT_SERIALIZABLE' && /global/.test(d.message),
    ),
  )
  // One global config for every project, with `testPathPatterns` as Jest 30's object.
  assert.equal(one.globalSetupArgs.globalConfig, two.globalSetupArgs.globalConfig)
  const { globalConfig } = one.globalSetupArgs
  assert.equal(Reflect.get(globalConfig, 'rootDir'), resolved.value.globalConfig.rootDir)
  const patterns = Reflect.get(globalConfig, 'testPathPatterns') as {
    constructor: { name: string }
    isSet(): boolean
    toPretty(): string
  }
  assert.equal(patterns.constructor.name, 'TestPathPatterns')
  assert.equal(patterns.isSet(), resolved.value.globalConfig.testPathPatterns.length > 0)
  assert.equal(patterns.toPretty(), resolved.value.globalConfig.testPathPatterns.join('|'))
  // Reading again builds another one: it is per read, not a module-level singleton.
  const again = (await readNeutral(root)).neutral.value[0]?.globalSetupArgs?.globalConfig
  assert.notEqual(again, globalConfig)
})

test('the root config’s hooks, with projects, leave every project the two configs a hook is called with, though a project has no hook of its own', async () => {
  const root = tree({
    'jest.config.js': `module.exports = {
  globalSetup: '<rootDir>/root-setup.js',
  globalTeardown: '<rootDir>/root-teardown.js',
  projects: ['<rootDir>/one', '<rootDir>/two'],
}
`,
    'root-setup.js': '',
    'root-teardown.js': '',
    'one/jest.config.js':
      "module.exports = { displayName: 'one', globalSetup: '<rootDir>/own.js' }\n",
    'one/own.js': '',
    'two/jest.config.js': "module.exports = { displayName: 'two' }\n",
  })
  const { neutral } = await readNeutral(root)
  const [one, two] = neutral.value
  assert.deepEqual(one?.globalSetup, [join(root, 'one/own.js')])
  assert.deepEqual(two?.globalSetup, [])
  for (const project of [one, two]) {
    const args = project?.globalSetupArgs
    assert.ok(args !== undefined)
    assert.equal(Reflect.get(args.globalConfig, 'globalSetup'), join(root, 'root-setup.js'))
    assert.equal(
      Reflect.get(args.projectConfig, 'rootDir'),
      project === one ? join(root, 'one') : join(root, 'two'),
    )
  }
})

test('a value in a transformer’s options that is no JSON is still dropped, with a warning, from the worker’s copy; a project with no hook carries no hook arguments', async () => {
  const transform = `transform: { '\\\\.ts$': ['<rootDir>/t.js', { re: /x/, keep: 'yes' }] },`
  const noHook = tree({
    'jest.config.js': `module.exports = { ${transform} }\n`,
    't.js': '',
  })
  const quiet = (await readNeutral(noHook)).neutral
  // The transformer's options cross to a worker, so only their JSON does: the regular expression is named.
  assert.ok(
    quiet.diagnostics.some(
      (d) => d.code === 'JEST_CONFIG_NOT_SERIALIZABLE' && d.key === 'transform["\\.ts$"].re',
    ),
    quiet.diagnostics.map((d) => `${d.code} ${d.key}`).join('\n'),
  )
  assert.equal(quiet.value[0]?.globalSetupArgs, undefined)
})

test('a project with no global setup or teardown carries no hook arguments', async () => {
  const { neutral } = await readNeutral(tree({ 'jest.config.js': 'module.exports = {}\n' }))
  const [project] = neutral.value
  assert.deepEqual(project?.globalSetup, [])
  assert.equal(project?.globalSetupArgs, undefined)
})

test('fakeTimers: enableGlobally is the timers policy, the rest are the defaults of every install', async () => {
  const root = tree({
    'jest.config.js': `module.exports = {
  fakeTimers: { enableGlobally: true, doNotFake: ['nextTick'], timerLimit: 500, now: 1000 },
}
`,
  })
  const { neutral } = await readNeutral(root)
  const [project] = neutral.value
  assert.equal(project?.policy.timers?.enableGlobally, true)
  assert.deepEqual(project?.fakeTimers, { doNotFake: ['nextTick'], timerLimit: 500, now: 1000 })
  assert.equal(typeof project?.seed, 'number')
  assert.ok(!neutral.diagnostics.some((d) => d.message.includes('fakeTimers')))
})

test('automock: true is the module policy and warns of nothing; the default leaves it to the dialect', async () => {
  const on = await readNeutral(tree({ 'jest.config.js': 'module.exports = { automock: true }\n' }))
  assert.equal(on.neutral.value[0]?.policy.module?.automock, true)
  assert.ok(!on.neutral.diagnostics.some((d) => d.key === 'automock'))
  const off = await readNeutral(tree({ 'jest.config.js': 'module.exports = {}\n' }))
  assert.equal(off.neutral.value[0]?.policy.module, undefined)
})

test('unmockedModulePathPatterns is the module policy as one expression and warns of nothing', async () => {
  const { neutral } = await readNeutral(
    tree({
      'jest.config.js':
        "module.exports = { automock: true, unmockedModulePathPatterns: ['/node_modules/lodash/', 'real\\\\.cjs$'] }\n",
    }),
  )
  const patterns = neutral.value[0]?.policy.module?.unmockedPathPatterns
  assert.equal(patterns?.length, 1)
  assert.equal(patterns?.[0]?.test('/p/node_modules/lodash/index.js'), true)
  assert.equal(patterns?.[0]?.test('/p/real.cjs'), true)
  assert.equal(patterns?.[0]?.test('/p/node_modules/other/index.js'), false)
  assert.ok(!neutral.diagnostics.some((d) => d.key === 'unmockedModulePathPatterns'))
})

test('no fakeTimers key: the timers policy is left to the dialect and no defaults cross', async () => {
  const root = tree({ 'jest.config.js': 'module.exports = {}\n' })
  const { neutral } = await readNeutral(root)
  const [project] = neutral.value
  assert.equal(project?.policy.timers, undefined)
  assert.deepEqual(project?.fakeTimers, {})
})

test('projects: one neutral project each', async () => {
  const root = tree({
    'jest.config.js': "module.exports = { projects: ['<rootDir>/a', { displayName: 'inline' }] }\n",
    'a/jest.config.js': "module.exports = { displayName: 'a' }\n",
  })
  const { neutral } = await readNeutral(root)
  assert.deepEqual(
    neutral.value.map((project) => project.name),
    ['a', 'inline'],
  )
})

test('the neutral project resolves to a worker config through @provino/config', async () => {
  const root = tree({
    'jest.config.js':
      "module.exports = { setupFiles: ['<rootDir>/before.js'], setupFilesAfterEnv: ['<rootDir>/after.js'], testEnvironmentOptions: { a: 1 }, clearMocks: true }\n",
    'before.js': '',
    'after.js': '',
    'env.js': 'export const env = {}\n',
  })
  const [project] = (await readNeutral(root)).neutral.value
  assert.ok(project !== undefined)
  const resolved = await resolveNeutralProject(project, {
    dialect: jestNodeDialect,
    environments: nodeEnvironments(root),
    ci: false,
  })
  assert.equal(resolved.dialect, jestNodeDialect)
  assert.equal(resolved.environment, 'node')
  // D283: a Jest project runs each file in a vm context of its own.
  assert.equal(resolved.isolation, 'realm')
  assert.deepEqual(resolved.config.setupFiles, [join(root, 'before.js')])
  assert.deepEqual(resolved.config.setupFilesAfterEnv, [join(root, 'after.js')])
  // One shape for every environment: the options live under `projectConfig`.
  assert.deepEqual(
    (resolved.config.environment.options.projectConfig as { testEnvironmentOptions: unknown })
      .testEnvironmentOptions,
    { a: 1 },
  )
  assert.equal(resolved.policy.mock.between.clear, true)
  assert.deepEqual(resolved.discovery, project.discovery)
  assert.ok(resolved.config.globals !== null)
})

test('skipNodeResolution reaches the loader config the coordinator resolves edges with (B23c)', async () => {
  const root = tree({
    'jest.config.js': 'module.exports = { skipNodeResolution: true }\n',
    'env.js': 'export const env = {}\n',
  })
  const [project] = (await readNeutral(root)).neutral.value
  assert.ok(project !== undefined)
  assert.equal(project.resolution?.skipNodeResolution, true)
  const resolved = await resolveNeutralProject(project, {
    dialect: jestNodeDialect,
    environments: nodeEnvironments(root),
    ci: false,
  })
  assert.equal(resolved.config.loader.skipNodeResolution, true)
})

test("haste: the default platform, then native, become the loader config's platforms", async () => {
  const cases: readonly [string, readonly string[] | undefined][] = [
    ["{ defaultPlatform: 'ios', platforms: ['android', 'ios', 'native'] }", ['ios', 'native']],
    // jest-resolve tries `native` only when `platforms` lists it, and no other listed platform.
    ["{ defaultPlatform: 'android', platforms: ['android', 'ios'] }", ['android']],
    ["{ platforms: ['native'] }", ['native']],
    ["{ defaultPlatform: 'native', platforms: ['native'] }", ['native']],
    ["{ platforms: ['android', 'ios'] }", undefined],
    ['{}', undefined],
  ]
  for (const [haste, expected] of cases) {
    const root = tree({
      'jest.config.js': `module.exports = { haste: ${haste} }\n`,
      'env.js': 'export const env = {}\n',
    })
    const [project] = (await readNeutral(root)).neutral.value
    assert.ok(project !== undefined)
    assert.deepEqual(project.resolution?.platforms, expected, haste)
    const resolved = await resolveNeutralProject(project, {
      dialect: jestNodeDialect,
      environments: nodeEnvironments(root),
      ci: false,
    })
    assert.deepEqual(resolved.config.loader.platforms, expected, haste)
  }
})

/**
 * A monorepo that holds Jest's own packages as workspace packages: `node_modules/<name>` is a
 * symlink to `packages/<name>`, and jest-resolve realpaths it, so a resolved path is
 * `<root>/packages/<name>/build/index.js`. `names` maps each directory to its package.json name.
 */
function workspaceTree(names: Readonly<Record<string, string>>): string {
  const files: Record<string, string> = { 'jest.config.js': 'module.exports = {}\n' }
  for (const [dir, name] of Object.entries(names)) {
    files[`packages/${dir}/package.json`] = `{ "name": "${name}" }\n`
    files[`packages/${dir}/build/index.js`] = ''
  }
  const root = tree(files)
  for (const dir of Object.keys(names)) {
    mkdirSync(join(root, 'node_modules'), { recursive: true })
    symlinkSync(join('..', 'packages', dir), join(root, 'node_modules', dir))
  }
  return root
}

/** The neutral project of a root's config with some resolved keys replaced. */
async function readNeutralWith(root: string, over: Partial<JestProjectConfig>) {
  const reader = createJestConfigReader({
    cwd: root,
    requireResolve: oracleRequireResolve,
    seed: 0,
  })
  const source = await reader.find(root)
  assert.ok(source !== undefined)
  const resolved = await reader.resolve(await reader.load(source), source)
  const [config] = resolved.value.configs
  assert.ok(config !== undefined)
  const { project, diagnostics } = jestProjectToNeutral(
    { ...config, ...over },
    resolved.value.globalConfig,
    { requireResolve: oracleRequireResolve },
  )
  return { value: [project], diagnostics }
}

test("Jest's own packages are recognised when they are workspace packages", async () => {
  const root = workspaceTree({
    'jest-runner': 'jest-runner',
    'jest-circus': 'jest-circus',
    'jest-environment-node': 'jest-environment-node',
    'babel-jest': 'babel-jest',
  })
  const at = (dir: string) => join(root, 'packages', dir, 'build', 'index.js')
  assert.equal(neutralEnvironmentName(at('jest-environment-node')), 'node')
  const neutral = await readNeutralWith(root, {
    runner: at('jest-runner'),
    testRunner: at('jest-circus'),
    testEnvironment: at('jest-environment-node'),
    transform: [['\\.[jt]sx?$', at('babel-jest'), {}]],
  })
  assert.deepEqual(neutral.diagnostics, [])
  const [project] = neutral.value
  assert.equal(project?.environment.name, 'node')
  // The default entry is recognised: the Oxc path runs, so no transform entry is left.
  assert.deepEqual(project?.transforms, [])
  assert.deepEqual(project?.standInTransformPatterns, ['\\.[jt]sx?$'])
  const named = await readNeutralWith(root, {
    transform: [['\\.[jt]sx?$', at('babel-jest'), { rootMode: 'upward' }]],
  })
  assert.equal(named.value[0]?.transforms[0]?.checksMockFactories, true)
})

test('a package at the same place with another name is not Jest’s own', async () => {
  const root = workspaceTree({ 'jest-runner': 'jest-runner-groups', 'babel-jest': 'swc-jest' })
  const at = (dir: string) => join(root, 'packages', dir, 'build', 'index.js')
  const neutral = await readNeutralWith(root, {
    runner: at('jest-runner'),
    testRunner: at('jest-runner'),
    testEnvironment: at('jest-runner'),
    transform: [['\\.[jt]sx?$', at('babel-jest'), { rootMode: 'upward' }]],
  })
  assert.deepEqual(
    neutral.diagnostics.map((d) => [d.level, d.key]),
    [
      ['warning', 'testRunner'],
      ['error', 'runner'],
    ].sort(),
  )
  assert.equal(neutral.value[0]?.environment.name, at('jest-runner'))
  assert.equal(neutral.value[0]?.transforms[0]?.checksMockFactories, undefined)
})

test('neutralEnvironmentName', () => {
  assert.equal(
    neutralEnvironmentName('/x/node_modules/jest-environment-node/build/index.js'),
    'node',
  )
  assert.equal(neutralEnvironmentName('jest-environment-node'), 'node')
  assert.equal(
    neutralEnvironmentName('/x/node_modules/jest-environment-jsdom/build/index.js'),
    'jsdom',
  )
  assert.equal(
    neutralEnvironmentName('/x/node_modules/@happy-dom/jest-environment/lib/index.js'),
    'happy-dom',
  )
  assert.equal(neutralEnvironmentName('/repo/env.js'), '/repo/env.js')
})

test('the reader finds nothing above a tree with no package.json', async () => {
  const reader = createJestConfigReader()
  assert.equal(await reader.find('/'), undefined)
  await assert.rejects(reader.find('/', '/no/such/config.js'), { code: 'JEST_CONFIG_NO_ROOT' })
})

test('jestNodeDialect is jestDialect with the reader', async () => {
  const { jestDialect } = await import('@provino/dialect-jest/internal/dialect')
  assert.equal(jestNodeDialect.name, 'jest')
  assert.equal(jestNodeDialect.policy, jestDialect.policy)
  assert.equal(jestNodeDialect.globals, jestDialect.globals)
  assert.ok(jestNodeDialect.configReader !== undefined)
  assert.ok(jestNodeDialect.configReader.candidates.includes('jest.config.ts'))
})

test('the default babel-jest transform stays on the Oxc path: no entries, no config, no marker', async () => {
  const root = tree({ 'jest.config.js': 'module.exports = {}\n' })
  const { neutral } = await readNeutral(root)
  const [project] = neutral.value
  assert.deepEqual(project?.transforms, [])
  assert.equal(project?.transformConfig, undefined)
  assert.equal(project?.transformHoistedMarkers, undefined)
  // The entry still takes what it matches, for `transformIgnorePatterns` (B23e).
  assert.deepEqual(project?.standInTransformPatterns, ['\\.[jt]sx?$'])
  assert.deepEqual(project?.transformIgnorePatterns, ['/node_modules/', '\\.pnp\\.[^\\/]+$'])
})

test('transform: {} takes no file: no entries and no stand-ins, present so the loader knows', async () => {
  const root = tree({ 'jest.config.js': 'module.exports = { transform: {} }\n' })
  const { neutral } = await readNeutral(root)
  const [project] = neutral.value
  assert.deepEqual(project?.transforms, [])
  assert.deepEqual(project?.standInTransformPatterns, [])
})

test('a named transform carries the project config as JSON and the hoisted marker', async () => {
  const root = tree({
    'jest.config.js': `module.exports = { transform: { '\\\\.ts$': ['<rootDir>/t.js', { a: 1 }] } }\n`,
    't.js': '',
  })
  const { neutral } = await readNeutral(root)
  const [project] = neutral.value
  assert.equal(project?.transforms.length, 1)
  // None stood in for, and still present: a file the rule doesn't match is taken by no transform.
  assert.deepEqual(project?.standInTransformPatterns, [])
  assert.equal(project?.transformConfig?.rootDir, project?.rootDir)
  assert.equal(project?.transformConfig?.cwd, project?.rootDir)
  assert.deepEqual(project?.transformHoistedMarkers, ['_getJestObj'])
  // It must clone, since it crosses to a worker.
  assert.deepEqual(structuredClone(project?.transformConfig), project?.transformConfig)
})

test('only a babel-jest rule checks mock factories: babel-plugin-jest-hoist is what throws in Jest', async () => {
  const root = tree({
    'jest.config.js': `module.exports = {
  transform: {
    '\\\\.jsx$': 'babel-jest',
    '\\\\.mjs$': ['babel-jest', { rootMode: 'upward' }],
    '\\\\.tsx$': ['@swc/jest', {}],
    '\\\\.cts$': 'ts-jest',
    '\\\\.ts$': '<rootDir>/t.js',
  },
}
`,
    't.js': '',
    'node_modules/babel-jest/package.json': '{ "name": "babel-jest", "main": "index.js" }\n',
    'node_modules/babel-jest/index.js': '',
    'node_modules/@swc/jest/package.json': '{ "name": "@swc/jest", "main": "index.js" }\n',
    'node_modules/@swc/jest/index.js': '',
    'node_modules/ts-jest/package.json': '{ "name": "ts-jest", "main": "index.js" }\n',
    'node_modules/ts-jest/index.js': '',
  })
  const { neutral } = await readNeutral(root)
  const [project] = neutral.value
  assert.deepEqual(
    project?.transforms.map(({ pattern, checksMockFactories }) => [pattern, checksMockFactories]),
    [
      ['\\.jsx$', true],
      ['\\.mjs$', true],
      ['\\.tsx$', undefined],
      ['\\.cts$', undefined],
      ['\\.ts$', undefined],
    ],
  )
})

test("an explicit cacheDirectory is carried; Jest's own default is not (D70)", async () => {
  const explicit = tree({
    'jest.config.js': "module.exports = { cacheDirectory: '<rootDir>/.ci-cache' }\n",
  })
  const [withDir] = (await readNeutral(explicit)).neutral.value
  assert.equal(withDir?.cacheDirectory, join(explicit, '.ci-cache'))
  const implicit = tree({ 'jest.config.js': 'module.exports = {}\n' })
  const [without] = (await readNeutral(implicit)).neutral.value
  assert.equal(without?.cacheDirectory, undefined)
  assert.equal(Object.hasOwn(without ?? {}, 'cacheDirectory'), false)
})

test('collectCoverage: the files that count, as shouldInstrument reads the config (B23b)', async () => {
  const root = tree({
    'jest.config.js': `module.exports = {
  collectCoverage: true,
  collectCoverageFrom: ['<rootDir>/src/**/*.ts', '!**/*.d.ts'],
  coveragePathIgnorePatterns: ['/node_modules/', '<rootDir>/gen/'],
  forceCoverageMatch: ['**/*.fixture.ts'],
  testMatch: ['**/*.spec.ts'],
  setupFiles: ['<rootDir>/before.js'],
}
`,
    'before.js': '',
  })
  const { neutral } = await readNeutral(root)
  assert.ok(!neutral.diagnostics.some((d) => d.key === 'collectCoverage'))
  assert.deepEqual(neutral.value[0]?.coverage, {
    provider: 'istanbul',
    globalRoot: root,
    projectRoot: root,
    // `<rootDir>/` comes off a collectCoverageFrom glob (normalize.ts).
    include: ['src/**/*.ts', '!**/*.d.ts'],
    includeRoot: true,
    force: ['**/*.fixture.ts'],
    testFiles: ['**/*.spec.ts'],
    testRegex: [],
    testIgnorePatterns: ['/node_modules/'],
    excludePatterns: ['/node_modules/', `${root}/gen/`],
    excludePaths: [join(root, 'before.js')],
  })
})

test('no coverage without collectCoverage; v8 collects (T8.12); thresholds are applied (T8.11)', async () => {
  const off = tree({ 'jest.config.js': 'module.exports = {}\n' })
  const [plain] = (await readNeutral(off)).neutral.value
  assert.equal(Object.hasOwn(plain ?? {}, 'coverage'), false)

  const v8 = tree({
    'jest.config.js': "module.exports = { collectCoverage: true, coverageProvider: 'v8' }\n",
  })
  const read = await readNeutral(v8)
  assert.equal(read.neutral.value[0]?.coverage?.provider, 'v8')
  assert.equal(
    read.neutral.diagnostics.some((d) => d.key === 'coverageProvider'),
    false,
  )

  const thresholds = tree({
    'jest.config.js':
      'module.exports = { collectCoverage: true, coverageThreshold: { global: { lines: 90 } } }\n',
  })
  const withThresholds = await readNeutral(thresholds)
  assert.ok(withThresholds.neutral.value[0]?.coverage !== undefined)
  // `coverageThreshold` is applied (T8.11): no "not applied" warning.
  assert.equal(
    withThresholds.neutral.diagnostics.some((d) => d.key === 'coverageThreshold'),
    false,
  )
})

test('NODE_PATH entries are module search paths ahead of modulePaths, as jest-resolve has them', async () => {
  const root = tree({ 'jest.config.js': "module.exports = { modulePaths: ['/from/config'] }\n" })
  const saved = process.env.NODE_PATH
  process.env.NODE_PATH = ['/abs/one', 'rel/two', ''].join(delimiter)
  try {
    const { neutral } = await readNeutral(root)
    const paths = neutral.value[0]?.resolution?.modulePaths
    assert.deepEqual(paths, ['/abs/one', join(root, 'rel/two'), '/from/config'])
  } finally {
    if (saved === undefined) delete process.env.NODE_PATH
    else process.env.NODE_PATH = saved
  }
})
