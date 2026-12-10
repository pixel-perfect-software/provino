// T11.6's second half: a normalized Jest project config as a `NeutralProject`, the data
// `@provino/config`'s `resolveNeutralProject` builds a run from. Every path is absolute already;
// patterns stay sources (no `RegExp`), and option objects must be JSON (a function or other value
// that can't cross to a worker is dropped with a warning naming it). Keys Provino reads but doesn't
// apply yet warn (gap 9 of `bundles/B14.md`: nothing is ignored silently).

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import type {
  Diagnostic,
  JsonValue,
  NeutralAlias,
  NeutralProject,
  NeutralTransform,
  PolicyOverrides,
} from '@provino/types'
import { hasBabelConfig } from './babel-config.ts'
import { jestCoverageFilter } from './coverage.ts'
import { jestHookArgs, jestRunGlobalHooks, list } from './global-hooks.ts'
import { hastePackages } from './haste-packages.ts'
import {
  type JestRequireResolve,
  NO_EXTENSION_ALIAS,
  projectJestRequireResolve,
} from './resolution.ts'
import type { JestGlobalConfig, JestProjectConfig } from './types.ts'

/**
 * Where the project's Prettier is, for the inline snapshot writer (B23d B1): `prettierPath` as the
 * config gave it, an absolute path when jest-config resolved it. The default (`prettier`) stays a
 * name that jest-snapshot resolves from Jest's own install (`require.resolve` in
 * `InlineSnapshots.ts` L56): here from the project's root first, then from Jest's install; `null`
 * when neither has it, which Jest's `MODULE_NOT_FOUND` catch makes "no formatting" too.
 */
function prettierPathOf(
  project: JestProjectConfig,
  requireResolve: JestRequireResolve | undefined,
): string | null {
  const { prettierPath } = project
  if (prettierPath === null || isAbsolute(prettierPath)) return prettierPath
  try {
    return createRequire(join(project.rootDir, 'package.json')).resolve(prettierPath)
  } catch {
    return (requireResolve ?? projectJestRequireResolve(project.rootDir))(prettierPath) ?? null
  }
}

/** The default transform `normalize` injects: `babel-jest` for `\.[jt]sx?$`. */
const DEFAULT_JS_PATTERN = '\\.[jt]sx?$'

/** The `name` of the `package.json` in a directory: `undefined` when it has none or can't be read. */
const manifestNames = new Map<string, string | undefined>()

function manifestName(dir: string): string | undefined {
  if (manifestNames.has(dir)) return manifestNames.get(dir)
  let name: string | undefined
  try {
    const manifest: unknown = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    if (typeof manifest === 'object' && manifest !== null && 'name' in manifest) {
      if (typeof manifest.name === 'string') name = manifest.name
    }
  } catch {
    // No readable package.json here: the caller looks in the parent.
    manifestNames.set(dir, undefined)
    return undefined
  }
  manifestNames.set(dir, name)
  return name
}

/**
 * Whether a resolved path is in the package `name`: by its text (the bare name, `name/…`, or an
 * install's `/node_modules/name/`), else, for an absolute path, by the `name` of the nearest
 * `package.json` above it. The second is for Jest's own packages as workspace packages
 * (`packages/jest-runner`), where jest-resolve's real path has no `node_modules` in it. A package
 * with another name at that place (a fork) is not it.
 */
function packageOf(path: string, name: string): boolean {
  if (path === name || path.startsWith(`${name}/`) || path.includes(`/node_modules/${name}/`)) {
    return true
  }
  if (!isAbsolute(path)) return false
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    const found = manifestName(dir)
    if (found !== undefined) return found === name
    if (dirname(dir) === dir) return false
  }
}

/** The two runner modules jest-light-runner 0.8 exports: `.` and `./child-process`. */
const LIGHT_RUNNER_ENTRY = /(?:^|[\\/])jest-light-runner[\\/]src[\\/](?:index|child-process)\.js$/

/**
 * Which runner runs the project's files, from its resolved `runner`: Jest's own (`jest-runner`)
 * or jest-light-runner (either entry). Any other runner is an error diagnostic: Provino runs a
 * project's tests itself, so a runner module it doesn't know would be ignored, and its results
 * could be anything (Track 11: an unsupported known key fails with a pointer).
 */
function runnerProfile(project: JestProjectConfig, diagnostics: Diagnostic[]): 'jest' | 'light' {
  if (LIGHT_RUNNER_ENTRY.test(project.runner)) return 'light'
  if (!packageOf(project.runner, 'jest-runner')) {
    diagnostics.push({
      level: 'error',
      code: 'JEST_CONFIG_UNSUPPORTED',
      key: 'runner',
      message: `The Jest runner "${project.runner}" is not supported: provino jest runs Jest's default runner and jest-light-runner (with its "jest-light-runner/child-process" entry). See ${COMPATIBILITY_GAPS}`,
    })
  }
  return 'jest'
}

/** Where the user reads what `provino jest` does with a key it can't apply. */
const COMPATIBILITY_GAPS =
  'https://github.com/pixel-perfect-software/provino/blob/main/wiki/compatibility.md#not-in-place-yet'

/**
 * The policy jest-light-runner's runs follow (recorded from it on Jest 30.5.2: the
 * `cli/light-runner-*` fixtures). It imports each test file with Node's own `import()`, so Node
 * resolves, interprets and caches every module (`module.engine: 'native'`), keeps one module cache
 * and one global for every file of a worker (isolation `none`), and sets no deadline on a test or
 * a hook (a timeout of 0, which is none), not even one the test or hook names itself
 * (`timeouts.perCall: 'ignore'`). Node loads every module, so no mock or name-mapping rule reaches
 * a shared package: both reach keys are off, which keeps the loader from walking the package graph
 * for them. Speed and compat agree: the native load skips the transform and the registry.
 *
 * It imports the files into its worker as they are, so a file's `process` is the worker's own
 * (`orchestrator.processObject: 'shared'`: an env variable a test sets reaches Node's own colour
 * detection), and it installs no console capture, so what a file writes goes straight to the
 * worker's streams and no reporter hears of it (`orchestrator.console: 'pass-through'`). It reads
 * no docblock, so a `@jest-environment` pragma changes nothing and the file runs in the worker's
 * own Node global (`orchestrator.environmentPragmas: []`, `cli/light-runner-docblock`;
 * jest-light-runner 0.8.2's `worker-runner.js` L142-L144 imports the file as it is). It skips
 * only a child whose mode is `skip`: a todo runs as jest-circus's empty function between the hooks
 * and passes (`core.collect.todo: 'empty-test'`), and a skipped describe is one pending result under
 * its own name, never walked into (`report.skippedSuite: 'one-result'`). Speed and compat agree
 * again: no copy of `process` and no capture to make.
 */
const LIGHT_RUNNER_POLICY = {
  module: { engine: 'native', mocksReachShared: false, mappersReachShared: false },
  core: {
    timeouts: { test: 0, hook: 0, perCall: 'ignore' },
    collect: { todo: 'empty-test' },
    // A skipped describe is one pending result, never walked into: a `.only` below it never runs.
    focus: { insideSkip: 'skipped' },
  },
  orchestrator: {
    isolationDefault: { default: 'none', byEnvironment: {} },
    processObject: 'shared',
    console: 'pass-through',
    environmentPragmas: [],
  },
  report: { skippedSuite: 'one-result' },
} as const satisfies PolicyOverrides

/**
 * `automock` and `unmockedModulePathPatterns` as the module policy. jest-runtime joins the patterns
 * with `|` into one `RegExp` and tests it against the resolved path (`_shouldMockCjs`), so the
 * policy gets that one expression; it is only read when automocking is on, `jest.enableAutomock()`
 * included, so the patterns cross whatever `automock` says.
 */
function jestModulePolicy(project: JestProjectConfig): PolicyOverrides {
  const patterns = project.unmockedModulePathPatterns ?? []
  if (!project.automock && patterns.length === 0) return {}
  return {
    module: {
      ...(project.automock ? { automock: true } : {}),
      ...(patterns.length > 0 ? { unmockedPathPatterns: [new RegExp(patterns.join('|'))] } : {}),
    },
  }
}

/** The keys a project may set that nothing applies yet, each with whether this project set it. */
function unappliedKeys(project: JestProjectConfig, profile: 'jest' | 'light'): readonly string[] {
  const keys: string[] = []
  // jest-light-runner has no module registry to mock in: its projects still read `automock` and apply none.
  if (project.automock && profile === 'light') keys.push('automock')
  if (project.resetModules) keys.push('resetModules')
  if (profile === 'light' && (project.unmockedModulePathPatterns ?? []).length > 0) {
    keys.push('unmockedModulePathPatterns')
  }
  if (project.errorOnDeprecated) keys.push('errorOnDeprecated')
  if (project.sandboxInjectedGlobals.length > 0) keys.push('sandboxInjectedGlobals')
  if (project.runtime !== undefined) keys.push('runtime')
  if (!packageOf(project.testRunner, 'jest-circus')) keys.push('testRunner')
  // jest-light-runner reads `runtime` from its options (a worker thread or a child process): Provino
  // runs the files in its own pool.
  if (profile === 'light' && Object.keys(project.runnerOptions).length > 0) {
    keys.push('runnerOptions')
  }
  return keys
}

/**
 * The neutral environment name for a resolved Jest `testEnvironment`: `node`, `jsdom` or
 * `happy-dom` for the packages that provide them, else the path itself.
 * @public
 */
export function neutralEnvironmentName(testEnvironment: string): string {
  if (packageOf(testEnvironment, 'jest-environment-node')) return 'node'
  if (packageOf(testEnvironment, 'jest-environment-jsdom')) return 'jsdom'
  if (packageOf(testEnvironment, '@happy-dom/jest-environment')) return 'happy-dom'
  return testEnvironment
}

/**
 * A value as JSON, or `undefined` (with each path that couldn't be kept in `dropped`). With
 * `quietFunctions` an object key that holds a function is left out and not named; a function in an
 * array (its place would turn into `null`) and every other value that is no JSON still is.
 */
function toJson(
  value: unknown,
  path: string,
  dropped: string[],
  quietFunctions: boolean,
): JsonValue | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return value
    dropped.push(path)
    return undefined
  }
  if (Array.isArray(value)) {
    return value.map(
      (item: unknown, index) => toJson(item, `${path}[${index}]`, dropped, quietFunctions) ?? null,
    )
  }
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, JsonValue> = {}
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined || (quietFunctions && typeof item === 'function')) continue
      const json = toJson(item, `${path}.${key}`, dropped, quietFunctions)
      if (json !== undefined) out[key] = json
    }
    return out
  }
  if (value !== undefined) dropped.push(path)
  return undefined
}

/**
 * The registered symbol jest-environment-node 30.5.2's constructor puts its deletion mode under on
 * the test's global (jest-util's `initializeGarbageCollectionUtils`, through `installCommonGlobals`),
 * as the key of `NeutralProject.globalSymbolValues`.
 */
const DELETION_MODE_KEY = '$$jest-deletion-mode'

/**
 * The deletion mode jest-environment-node reads from `testEnvironmentOptions.globalsCleanup`
 * (`readGlobalsCleanupConfig`, src/index.ts L379-L400: the value's string form in lower case when
 * it is `off`, `on` or `soft`), else `soft` (`initializeGarbageCollectionUtils`' default; the
 * environment's validation warning for another value is not printed here). Recorded:
 * `env/node-deletion-mode`.
 */
function deletionMode(options: Readonly<Record<string, JsonValue>>): 'off' | 'on' | 'soft' {
  const raw = options.globalsCleanup
  const mode = raw === undefined || raw === null ? undefined : String(raw).toLowerCase()
  return mode === 'off' || mode === 'on' || mode === 'soft' ? mode : 'soft'
}

/**
 * `value` as the JSON object a worker gets, with a warning for each part left out. `quietFunctions`
 * is for a transformer's options: a build hook there (next/jest's
 * `compilerOptions.runAfterProductionCompile`) is something a test never calls, and Jest says
 * nothing of it.
 */
function jsonObject(
  value: unknown,
  key: string,
  diagnostics: Diagnostic[],
  quietFunctions = false,
): Readonly<Record<string, JsonValue>> {
  const dropped: string[] = []
  const json = toJson(value ?? {}, key, dropped, quietFunctions)
  for (const path of dropped) {
    diagnostics.push({
      level: 'warning',
      code: 'JEST_CONFIG_NOT_SERIALIZABLE',
      key: path,
      message: `Jest config value "${path}" can't be carried to a test worker (only JSON values can), so it is left out.`,
    })
  }
  if (typeof json !== 'object' || json === null || isJsonArray(json)) return {}
  return json
}

function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value)
}

/**
 * The platforms jest-resolve tries before the plain extensions, in its order: `haste.defaultPlatform`
 * when it is truthy, then `native` when `haste.platforms` lists it (jest-resolve 30.5.1
 * `build/index.js` L682-L697, the `Resolver` constructor, which jest-runtime 30.5.2's
 * `createResolver` hands `config.haste.defaultPlatform` and `.platforms`). Any other platform in
 * the list is never tried. A repeat is dropped: it would find nothing the first try missed.
 */
function hastePlatforms(haste: JestProjectConfig['haste']): string[] {
  const found: string[] = []
  const { defaultPlatform, platforms } = haste
  if (typeof defaultPlatform === 'string' && defaultPlatform !== '') found.push(defaultPlatform)
  if (Array.isArray(platforms) && platforms.includes('native') && !found.includes('native')) {
    found.push('native')
  }
  return found
}

/** The `NODE_PATH` directories, absolute against `cwd`, as jest-resolve reads them. */
function nodePathEntries(cwd: string, env: NodeJS.ProcessEnv): string[] {
  return (env.NODE_PATH ?? '')
    .split(delimiter)
    .filter((entry) => entry !== '')
    .map((entry) => resolve(cwd, entry))
}

function isDefaultTransform(transform: JestProjectConfig['transform']): boolean {
  const [only, ...rest] = transform
  return (
    only !== undefined &&
    rest.length === 0 &&
    only[0] === DEFAULT_JS_PATTERN &&
    packageOf(only[1], 'babel-jest') &&
    Object.keys(only[2] ?? {}).length === 0
  )
}

/** What `jestProjectToNeutral` needs besides the normalized config. */
export interface ToNeutralOptions {
  /** Whether the config named a `cacheDirectory`, so it is the user's (D70). Default: no. */
  readonly cacheDirectorySet?: boolean
  /** The variables Jest reads (`NODE_PATH`). Default: `process.env`. */
  readonly env?: NodeJS.ProcessEnv
  /** Where Jest's own packages resolve from. Default: the project's own Jest. */
  readonly requireResolve?: JestRequireResolve
}

/**
 * One normalized project as a `NeutralProject`, with a warning for each key it reads but doesn't
 * apply yet. `globalConfig` is the run's (`passWithNoTests`, `maxConcurrency`, the global-only keys).
 * @public
 */
export function jestProjectToNeutral(
  project: JestProjectConfig,
  globalConfig: JestGlobalConfig,
  options: ToNeutralOptions = {},
): { readonly project: NeutralProject; readonly diagnostics: readonly Diagnostic[] } {
  const diagnostics: Diagnostic[] = []
  const profile = runnerProfile(project, diagnostics)
  for (const key of unappliedKeys(project, profile)) {
    diagnostics.push({
      level: 'warning',
      code: 'JEST_CONFIG_NOT_APPLIED',
      key,
      message: `${key} is read but not applied yet. See ${COMPATIBILITY_GAPS}`,
    })
  }
  // Each JSON view of the config once, so a value that can't be cloned warns once.
  const testEnvironmentOptions = jsonObject(
    project.testEnvironmentOptions,
    'testEnvironmentOptions',
    diagnostics,
  )
  const globalValues = jsonObject(project.globals, 'globals', diagnostics)
  const fakeTimers = jsonObject(project.fakeTimers, 'fakeTimers', diagnostics)
  // Decision D44: `jest-environment-node` is the built-in `node`; every other environment, jsdom
  // included, is the project's own Jest environment class, named by its path and run through the
  // adapter (`jestEnvironment`), so the DOM is the one Jest would build.
  // jest-light-runner never reads `testEnvironment` or its options: every file runs in the worker's
  // own Node global.
  // jest-environment-node itself: the light runner constructs no environment.
  const builtInNode =
    profile !== 'light' && neutralEnvironmentName(project.testEnvironment) === 'node'
  const isNode = profile === 'light' || builtInNode
  const environment = isNode ? 'node' : project.testEnvironment
  // `--coverage` (or the key): the files that count, as `shouldInstrument` decides (B23b), under
  // either provider (T8.12). A `--collectTests` run executes nothing, so it collects nothing.
  const collects = globalConfig.collectCoverage && !globalConfig.collectTests

  const aliases: NeutralAlias[] = project.moduleNameMapper.map(([pattern, target]) => ({
    pattern,
    targets: typeof target === 'string' ? [target] : [...target],
  }))
  // Jest's default `babel-jest` entry, with no options, stays Provino's own Oxc transform when the
  // project has no Babel config: babel-jest then only hoists, which our hoister matches (D7). With
  // a Babel config (D68) it runs as Jest runs it, plugins and presets included, as does any
  // transform the config names itself (T3.8).
  const implicit = isDefaultTransform(project.transform)
  const babelJestResolved =
    (options.requireResolve ?? projectJestRequireResolve(project.rootDir))('babel-jest') !==
    undefined
  const withBabel = implicit && hasBabelConfig(project.rootDir)
  // A project that dropped Jest for Provino may keep a Babel config for its app build while no
  // `babel-jest` resolves: the implicit entry is not worth failing the run, the Oxc path runs.
  if (withBabel && !babelJestResolved) {
    diagnostics.push({
      level: 'warning',
      code: 'JEST_CONFIG_NOT_APPLIED',
      key: 'transform',
      message:
        "The project's Babel config was not applied: babel-jest is not installed, so Provino's own transform runs instead.",
    })
  }
  const skipImplicit = implicit && !(withBabel && babelJestResolved)
  // jest-light-runner transforms nothing: Node strips a TypeScript file's types itself.
  const transformed = profile === 'jest'
  // Jest's default babel-jest instruments what it transforms, with the process's cwd as Babel's
  // (the files outside it are not instrumented): the Oxc path stands in for it, so it keeps that
  // root too. A transform the config names goes through Jest's ScriptTransformer, under `rootDir`.
  // Under the v8 provider nothing is instrumented, so only `shouldInstrument` decides.
  const babelInstruments = implicit && globalConfig.coverageProvider !== 'v8'
  const coverage = collects
    ? jestCoverageFilter(project, globalConfig, { babelInstruments })
    : undefined
  // One pass: the entries become transforms, or, when the Oxc path stands in for them, only their
  // patterns, which still claim what they match.
  const transforms: NeutralTransform[] = []
  const standInTransformPatterns: string[] = []
  for (const [pattern, module, options] of transformed ? project.transform : []) {
    if (skipImplicit) standInTransformPatterns.push(pattern)
    else {
      transforms.push({
        pattern,
        module,
        options: jsonObject(options, `transform["${pattern}"]`, diagnostics, true),
        // Jest's out-of-scope check on a `jest.mock` factory is babel-plugin-jest-hoist's, which
        // only babel-jest runs (babel-preset-jest); `@swc/jest` and ts-jest hoist without it.
        ...(packageOf(module, 'babel-jest') ? { checksMockFactories: true } : {}),
      })
    }
  }
  const mock = {
    between: {
      clear: project.clearMocks,
      reset: project.resetMocks,
      restore: project.restoreMocks,
    },
  }
  // `snapshotFormat` is pretty-format's options, already merged over Jest's two defaults: the two
  // the policy types go in their keys, the rest (`indent`, `maxDepth`, `min`, ...) in `extra`.
  const { escapeString, printBasicPrototype, ...otherFormat } = project.snapshotFormat
  const policy: PolicyOverrides = {
    core: {
      injectGlobals: project.injectGlobals,
      maxConcurrency: globalConfig.maxConcurrency,
      // jest-circus reads `globalConfig.waitForUnhandledRejections` (`jestAdapterInit.ts` L167).
      ...(globalConfig.waitForUnhandledRejections
        ? { errors: { waitForUnhandledRejections: true } }
        : {}),
      // circus runs hooks with `hook.timeout || getState().testTimeout`, and `testTimeout` is
      // `globalConfig.testTimeout`: the one value is the default of tests and of hooks. The light
      // runner reads neither.
      ...(profile === 'light'
        ? LIGHT_RUNNER_POLICY.core
        : project.testTimeout === undefined
          ? {}
          : {
              timeouts: {
                test: project.testTimeout,
                hook: project.testTimeout,
                teardown: project.testTimeout,
              },
            }),
    },
    mock,
    // jest-runtime sets `_shouldAutoMock` from `config.automock` as it is built, so every module a
    // file or its setup files require is automocked unless unmocked (`module/automock-config`).
    ...(profile === 'light' ? { module: LIGHT_RUNNER_POLICY.module } : jestModulePolicy(project)),
    // `--expand` is `globalConfig.expand`: Jest's `jestExpect.setState({ expand })` and circus's
    // `state.expand` (a failed `node:assert` call's diff) both read it.
    ...(globalConfig.expand ? { expect: { expand: true } } : {}),
    // jest-circus installs the fake clock for every file when `fakeTimers.enableGlobally` is set.
    ...(project.fakeTimers.enableGlobally === true ? { timers: { enableGlobally: true } } : {}),
    orchestrator: {
      passWithNoTests: globalConfig.passWithNoTests,
      slowTestThresholdMs: project.slowTestThreshold * 1000,
      // `testFailureExitCode` is what Jest exits with when the run didn't succeed: a failed test
      // or file, and an error outside the tests (`readResultsAndExit`).
      exitCodes: {
        failure: globalConfig.testFailureExitCode,
        unhandled: globalConfig.testFailureExitCode,
      },
      ...(profile === 'light' ? LIGHT_RUNNER_POLICY.orchestrator : {}),
    },
    ...(profile === 'light' ? { report: LIGHT_RUNNER_POLICY.report } : {}),
    snapshot: {
      serializers: [...project.snapshotSerializers],
      // `prettierPath` as jest-config resolved it (a path, or `null`: Jest's default is optional,
      // so a project without Prettier has none), for the inline snapshot writer (B23d B1).
      inline: { prettierPath: prettierPathOf(project, options.requireResolve) },
      format: {
        ...(typeof escapeString === 'boolean' ? { escapeString } : {}),
        ...(typeof printBasicPrototype === 'boolean' ? { printBasicPrototype } : {}),
        extra: jsonObject(otherFormat, 'snapshotFormat', diagnostics),
      },
    },
  }
  const globalSetup = list(project.globalSetup)
  const globalTeardown = list(project.globalTeardown)
  const hasGlobalHooks =
    globalSetup.length > 0 ||
    globalTeardown.length > 0 ||
    jestRunGlobalHooks(globalConfig) !== undefined
  const platforms = hastePlatforms(project.haste)
  const neutral: NeutralProject = {
    name: project.displayName?.name ?? '',
    rootDir: project.rootDir,
    discovery: {
      roots: [...project.roots],
      extensions: [...project.moduleFileExtensions],
      includePatterns:
        project.testRegex.length > 0
          ? { kind: 'regex', patterns: [...project.testRegex] }
          : { kind: 'glob', patterns: [...project.testMatch] },
      excludePatterns: [...project.testPathIgnorePatterns],
      crawlIgnorePatterns: [
        ...project.modulePathIgnorePatterns,
        // jest-runtime `createHasteMap`: a cache directory inside the root is not crawled. It
        // joins the ignore regular expression as it is, unescaped, as Jest builds it.
        ...(project.cacheDirectory.startsWith(`${project.rootDir}/`)
          ? [project.cacheDirectory]
          : []),
      ],
    },
    setupFiles: [...project.setupFiles],
    setupFilesAfterEnv: [...project.setupFilesAfterEnv],
    globalSetup,
    globalTeardown,
    // `fn(globalConfig, projectConfig)`: Jest's own two configs, as they are (a hook runs in the
    // coordinator, so they need not be JSON: nothing is lost to it). The run's own hooks (the root
    // config's, with `projects`) are called with the first project's config, whichever project
    // that is: every project keeps the two.
    ...(hasGlobalHooks ? { globalSetupArgs: jestHookArgs(project, globalConfig) } : {}),
    environment: {
      name: environment,
      // One shape for every environment: the adapter's class (absent for the built-in `node`) and
      // what a Jest environment class reads of `projectConfig`.
      options: {
        ...(isNode ? {} : { module: project.testEnvironment }),
        // What the class's constructor and `handleTestEvent`'s state read of Jest's `globalConfig`.
        globalConfig: {
          testLocationInResults: project.testLocationInResults,
          maxConcurrency: globalConfig.maxConcurrency,
          expand: globalConfig.expand,
          seed: globalConfig.seed,
          ...(globalConfig.randomize === true ? { randomize: true } : {}),
          // circus reads it only when truthy (`jestAdapterInit.ts` L79-L81).
          ...(globalConfig.testTimeout ? { testTimeout: globalConfig.testTimeout } : {}),
        },
        projectConfig: {
          rootDir: project.rootDir,
          cwd: project.cwd,
          testEnvironment: project.testEnvironment,
          testEnvironmentOptions,
          globals: globalValues,
          fakeTimers,
          injectGlobals: project.injectGlobals,
        },
      },
    },
    aliases,
    globalValues,
    ...(builtInNode
      ? { globalSymbolValues: { [DELETION_MODE_KEY]: deletionMode(testEnvironmentOptions) } }
      : {}),
    // What every install is layered over (jest-runtime `useFakeTimers`: `{...config.fakeTimers, ...own}`).
    fakeTimers: Object.fromEntries(
      Object.entries(fakeTimers).filter(([key]) => key !== 'enableGlobally'),
    ),
    seed: globalConfig.seed,
    ...(coverage === undefined ? {} : { coverage }),
    ...(globalConfig.randomize === true ? { randomize: true as const } : {}),
    resolution: {
      moduleDirectories: [...project.moduleDirectories],
      // Jest's resolver searches `NODE_PATH` before `modulePaths` (`jest-resolve` `Resolver`).
      modulePaths: [
        ...nodePathEntries(project.cwd, options.env ?? process.env),
        ...(project.modulePaths ?? []),
      ],
      ...(project.resolver === undefined ? {} : { resolver: project.resolver }),
      ...(project.extensionsToTreatAsEsm.length === 0
        ? {}
        : { esmExtensions: [...project.extensionsToTreatAsEsm] }),
      ...(project.skipNodeResolution === true ? { skipNodeResolution: true } : {}),
      // jest-resolve has no extension alias: `./x.js` is the file `x.js`, never `x.ts`.
      extensionAlias: NO_EXTENSION_ALIAS,
      ...(platforms.length === 0 ? {} : { platforms }),
    },
    transforms,
    // The default entry the Oxc path stands in for still takes what it matches (`\.[jt]sx?$`), as
    // `ScriptTransformer.shouldTransform` asks of every module, `node_modules` ones included: a
    // package `transformIgnorePatterns` lets through is transformed (B23e, D115).
    // Present whenever Jest's ScriptTransformer runs, so a project file no pattern matches is
    // taken by no transform (`_getTransformPatternAndPath`), `transform: {}` included.
    ...(transformed ? { standInTransformPatterns } : {}),
    transformIgnorePatterns: [...project.transformIgnorePatterns],
    // What a transformer reads as `config`: the project config as JSON (ts-jest reads `rootDir`,
    // `cwd`, `globals` and `testMatch` from it). Nothing in a normalized config fails to clone.
    ...(transforms.length === 0
      ? {}
      : {
          transformConfig: jsonObject(project, 'transformConfig', []),
          // babel-plugin-jest-hoist 30.5.0 writes `_getJestObj` into every file it hoists in
          // (recorded in `packages/transform/src/jest-host/host.test.ts`'s fixture).
          transformHoistedMarkers: ['_getJestObj'],
        }),
    snapshotSerializers: [...project.snapshotSerializers],
    ...(project.snapshotResolver === undefined
      ? {}
      : { snapshotResolver: project.snapshotResolver }),
    // B23c, T9.16: the project's own extractor (an absolute path, as `normalize` resolved it; the
    // module exports an object, read as its `default`) and the watch crawl's ignore patterns.
    // `watchman` only picks Jest's crawl and watch backend, which no result shows (Gaps 5).
    ...(project.dependencyExtractor === undefined
      ? {}
      : { affected: { extractor: { module: project.dependencyExtractor, export: 'default' } } }),
    ...(project.watchPathIgnorePatterns.length === 0
      ? {}
      : { watch: { ignorePatterns: [...project.watchPathIgnorePatterns] } }),
    // Jest's `/tmp/jest_*` default is not Provino's to use (D70); a directory the config chose is.
    ...(options.cacheDirectorySet === true ? { cacheDirectory: project.cacheDirectory } : {}),
    policy,
  }
  return { project: neutral, diagnostics }
}

/**
 * The project with Jest's haste packages (D260) as `resolution.fallbackPackages` and its manual
 * mocks, every `__mocks__` file under the roots (D266), as `resolution.manualMocks`, and the
 * collision and duplicate-mock warnings jest-haste-map prints. Jest builds a project's haste map only for a run or a listing,
 * after `--showConfig`, `--clearCache` and the project selection (`jest-core` `cli/index.ts`),
 * so `provino jest` calls this for the projects that run, never `toNeutral`. jest-light-runner
 * resolves with Node's own `import()`, which has no such fallback, so its projects crawl nothing.
 * @public
 */
export function jestHastePackages(
  neutral: NeutralProject,
  project: JestProjectConfig,
): { readonly project: NeutralProject; readonly diagnostics: readonly Diagnostic[] } {
  if (LIGHT_RUNNER_ENTRY.test(project.runner)) return { project: neutral, diagnostics: [] }
  const { packages, mocks, diagnostics } = hastePackages(project)
  const resolution = {
    ...neutral.resolution,
    ...(Object.keys(packages).length === 0 ? {} : { fallbackPackages: packages }),
    manualMocks: mocks,
  }
  return { project: { ...neutral, resolution }, diagnostics }
}
