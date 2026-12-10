import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { JsonValue } from './clone-safe.ts'
import type { SerializedModuleHost } from './config.ts'
import type { SerializedCoverageConfig } from './coverage.ts'
import type { EnvironmentRef, EnvironmentResolver } from './environment.ts'
import type { HoistPolicy } from './hoist.ts'
import type { FileRegistry, ModuleMockRegistry } from './loader.ts'
import type {
  GlobalSetupArgs,
  MockPolicy,
  ModuleRef,
  PolicyOverrides,
  TimersPolicy,
} from './policy/index.ts'
import type { SerializedModuleMapper } from './resolve.ts'
import type { CliDialect } from './run-request.ts'
import type { DefaultRetry, DescribeRetry, DescribeRetryResult } from './runtime/context.ts'

/**
 * Dialect option types by dialect name. Each dialect package augments it:
 * `declare module '@provino/types' { interface DialectRegistry { jest: JestDialectOptions } }`.
 * Augmentation is program-wide, so a program sees every dialect any of its files references.
 * @public
 */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by dialect packages (declaration merging).
export interface DialectRegistry {}

/**
 * The name of a registered dialect.
 * @public
 */
export type DialectName = keyof DialectRegistry & string

// Track 11 adds signals.
/**
 * What `detect` sees when scoring how well a dialect fits a project.
 * @public
 */
export interface DetectContext {
  readonly root: string
  /** The root `package.json`, or `undefined` when there is none. */
  readonly packageJson: Readonly<Record<string, unknown>> | undefined
  /** The config files found in the root. */
  readonly configFiles: readonly string[]
}

/**
 * A problem found while reading a config.
 * @public
 */
export interface Diagnostic {
  /** `error` or `warning`. */
  readonly level: 'error' | 'warning'
  /** A stable code for the problem. */
  readonly code: string
  readonly message: string
  /** The config key the problem is about, when there is one. */
  readonly key?: string
}

/**
 * Where a runner's config was found: a config file, a `package.json` (its runner key), or config
 * given as text (Jest's `--config '{…}'`). `path` is absolute: the file, or for `inline` the
 * directory the config's relative paths start from.
 * @public
 */
export type ConfigSource =
  | { readonly kind: 'file' | 'package-json'; readonly path: string }
  | { readonly kind: 'inline'; readonly path: string; readonly text: string }

/**
 * What a reader step returns: its value and the problems it found along the way (warnings, such as
 * Jest's "did you mean"; an error is thrown, not returned).
 * @public
 */
export interface ConfigReadOutcome<Value> {
  /** What the step produced. */
  readonly value: Value
  /** The warnings the step found. */
  readonly diagnostics: readonly Diagnostic[]
}

/**
 * One module-mapping rule (Jest's `moduleNameMapper` entry): a specifier matching `pattern` (a
 * regular expression's source) is replaced by the first of `targets` that resolves, with `$1`…
 * from the match. Rules run in order and the first match wins.
 * @public
 */
export interface NeutralAlias {
  /** The regular expression source a specifier must match. */
  readonly pattern: string
  /** The replacements to try, in order; `$1` and the like refer to the match. */
  readonly targets: readonly string[]
}

/**
 * The resolver keys of a project. Absent keys keep the resolver's defaults.
 * @public
 */
export interface NeutralResolution {
  /** Directory names searched for packages, such as `node_modules`. */
  readonly moduleDirectories?: readonly string[]
  /** Absolute directories. */
  readonly modulePaths?: readonly string[]
  /**
   * Package directories by package name (absolute), tried only after a bare specifier misses:
   * `name/rest` resolves `<directory>/rest` (and `name` the directory itself), ignoring the
   * package's `exports`. Absent or empty: none.
   */
  readonly fallbackPackages?: Readonly<Record<string, string>>
  /**
   * The root manual mocks, name to absolute file, when the dialect lists them itself (Jest's haste
   * map takes every `__mocks__` directory under the roots). Absent: each root's own `__mocks__`.
   */
  readonly manualMocks?: Readonly<Record<string, string>>
  /**
   * Replaces the resolver's default extension alias (a `.js` specifier finds `.ts` first): each
   * key's targets are the extensions tried for it. Absent: the default alias.
   */
  readonly extensionAlias?: Readonly<Record<string, readonly string[]>>
  /** Extensions whose files run as ES modules beyond `.mjs` and a module package's `.js` (Jest's `extensionsToTreatAsEsm`). */
  readonly esmExtensions?: readonly string[]
  /** An absolute path to a custom resolver module (Jest's `resolver`). */
  readonly resolver?: string
  /** The affected-test graph skips node lookups of bare names (Jest's `skipNodeResolution`). */
  readonly skipNodeResolution?: boolean
  /**
   * Platform names a module file may carry before its extension (`Button.ios.ts`), in the order
   * they are tried: a specifier without an extension tries every extension with the first, then
   * every extension with the next, then the plain extensions. Absent or empty: none.
   */
  readonly platforms?: readonly string[]
}

/**
 * One transform rule (Jest's `transform` entry): a file whose path matches `pattern` (a regular
 * expression's source) goes through `module` (an absolute path, or the bare name of a package the
 * runner itself ships) with `options`.
 * @public
 */
export interface NeutralTransform {
  /** The regular expression source a file path must match. */
  readonly pattern: string
  /** The transformer: an absolute path, or the bare name of a package the runner ships. */
  readonly module: string
  /** The options handed to the transformer. */
  readonly options: JsonValue
  /**
   * The transformer checks what a hoisted mock factory references itself (Jest's `babel-jest`).
   * Carried but read by nothing: a hosted transformer's output runs as written, so Provino's
   * hoister never checks it.
   */
  readonly checksMockFactories?: boolean
}

/**
 * How a project finds its test files. Patterns match absolute paths. `includePatterns` is globs
 * (Jest's `testMatch`) or regular expressions' sources (`testRegex`), never both;
 * `excludePatterns` (`testPathIgnorePatterns`) and `crawlIgnorePatterns`
 * (`modulePathIgnorePatterns`) are regular expressions' sources. `extensions` have no dot.
 * @public
 */
export interface NeutralDiscovery {
  /** Absolute directories to look in. */
  readonly roots: readonly string[]
  /** File extensions, without the dot. */
  readonly extensions: readonly string[]
  /** The patterns a test file matches, as globs or as regular expressions. */
  readonly includePatterns: {
    readonly kind: 'glob' | 'regex'
    readonly patterns: readonly string[]
  }
  /** Regular expression sources of paths that are never test files. */
  readonly excludePatterns: readonly string[]
  /** Regular expression sources of paths the file crawl skips. */
  readonly crawlIgnorePatterns: readonly string[]
}

/**
 * One project as a dialect's config reader hands it to the neutral config (`resolveNeutralProject`
 * in `@provino/config`). It stays in the coordinator, but holds no `RegExp` and no function, and
 * every path in it is absolute, so what is built from it can cross to a worker.
 * @public
 */
export interface NeutralProject {
  /** `''` when the config gives none. */
  readonly name: string
  /** Absolute path of the project root. */
  readonly rootDir: string
  /** How the project finds its test files. */
  readonly discovery: NeutralDiscovery
  /** Absolute paths, run before the test framework is installed (Jest's `setupFiles`). */
  readonly setupFiles: readonly string[]
  /** Absolute paths, run after it (Jest's `setupFilesAfterEnv`, Vitest's `setupFiles`). */
  readonly setupFilesAfterEnv: readonly string[]
  /** Absolute paths, or `[]`. Run in the coordinator, once per distinct path. */
  readonly globalSetup: readonly string[]
  /** Absolute paths of the global teardown modules, or `[]`. */
  readonly globalTeardown: readonly string[]
  /**
   * What a global setup or teardown function receives under the policy's
   * `global-and-project-config` signature (Jest's `GlobalConfig` and `ProjectConfig`, as the
   * reader holds them). It stays in the coordinator, where the hook runs, so it need not be JSON.
   * Absent when neither the project nor the run has a global setup or teardown, or for a
   * signature that takes the project. A project with no hook of its own still has it when the run
   * has one (Jest's root `globalSetup` with `projects`): that hook is called with the config of the
   * first project.
   */
  readonly globalSetupArgs?: GlobalSetupArgs
  /**
   * Values every worker of this project can read (Vitest's `test.provide`, read in a test with
   * `inject`), by key. They stay in the coordinator, which checks that each one can be cloned
   * and layers a global setup's own `provide` over them. Absent for none.
   */
  readonly provide?: Readonly<Record<string, unknown>>
  /** The environment's neutral name (`node`, `jsdom`), or an absolute path to a custom one. */
  readonly environment: {
    readonly name: string
    readonly options: Readonly<Record<string, JsonValue>>
    /**
     * What the dialect's `environmentResolver` reads of the project's environment config beside the
     * environment's own `options` (a Vitest project's whole `environmentOptions`, which a docblock
     * with no options gets). The environment's `setup` never sees it. Absent for most projects.
     */
    readonly resolverOptions?: { readonly [key: string]: JsonValue }
  }
  /** The module-mapping rules, in order. */
  readonly aliases: readonly NeutralAlias[]
  /**
   * Module mappers, in order, run after `aliases`: a factory's `ModuleRef` and the data it is
   * called with (Vite's `resolve.alias`, whose rules a regular-expression alias can't carry).
   * Absent means none.
   */
  readonly mappers?: readonly SerializedModuleMapper[]
  /** How specifiers resolve beyond `aliases` (Jest's `moduleDirectories`, `modulePaths`, `resolver`). */
  readonly resolution?: NeutralResolution
  /** Which files count toward coverage, when the project or the run turns it on. Absent means off. */
  readonly coverage?: SerializedCoverageConfig
  /** Values put on the environment's global before `setupFiles` (Jest's `globals`), as data. */
  readonly globalValues?: Readonly<Record<string, JsonValue>>
  /**
   * Values put on the environment's global before `setupFiles`, each under the registered symbol
   * `Symbol.for(key)` (Jest's Node environment holds its `globalsCleanup` mode under
   * `Symbol.for('$$jest-deletion-mode')`). Absent means none.
   */
  readonly globalSymbolValues?: Readonly<Record<string, JsonValue>>
  /**
   * The project's fake-timer defaults (Jest's `fakeTimers`: `now`, `doNotFake`, `timerLimit`,
   * `advanceTimers`, `legacyFakeTimers`): what every `useFakeTimers` call, and the global install
   * `policy.timers.enableGlobally` asks for, is layered over.
   */
  readonly fakeTimers?: Readonly<Record<string, JsonValue>>
  /** The run's random seed (Jest's `seed`, `jest.getSeed()`); one for every worker of a run. */
  readonly seed?: number
  /** Shuffle each file's suites with the seed (Jest's `randomize`). Absent means the declared order. */
  readonly randomize?: true
  /** The transform rules, in order. */
  readonly transforms: readonly NeutralTransform[]
  /**
   * The patterns of the transform entries the dialect left out of `transforms` because Provino's
   * own pipeline stands in for them (Jest's default `babel-jest` with no Babel config): a file one
   * matches is still taken by a transform, which `transformIgnorePatterns` can opt out of. Present,
   * even empty, it also says the dialect takes a project file only by a pattern (Jest's
   * `ScriptTransformer`): one that neither these nor a `transforms` pattern matches is taken by none.
   * Absent means none, and every project file is taken.
   */
  readonly standInTransformPatterns?: readonly string[]
  /** Regular expressions' sources: files they match are not transformed. */
  readonly transformIgnorePatterns: readonly string[]
  /**
   * What a transformer reads as its `config` option (Jest's `ProjectConfig`), as JSON. Absent
   * when no transform is configured.
   */
  readonly transformConfig?: Readonly<Record<string, JsonValue>>
  /** Identifiers in a transformer's output that show it hoisted mocks itself; `[]` or absent for none. */
  readonly transformHoistedMarkers?: readonly string[]
  /** Absolute paths. */
  readonly snapshotSerializers: readonly string[]
  /** The project's own snapshot resolver module, an absolute path (Jest's `snapshotResolver`); absent for none. */
  readonly snapshotResolver?: string
  /** Watch mode's own settings (Jest's `watchPathIgnorePatterns`: regular expressions' sources). */
  readonly watch?: { readonly ignorePatterns: readonly string[] }
  /** Affected-test selection's own settings. */
  readonly affected?: {
    /**
     * The project's own dependency extractor (Jest's `dependencyExtractor`), read before the
     * policy's. The module exports an object (`{ extract, cacheKey }`), not a function, so the
     * coordinator imports it plainly (the ref's export, else `default`) and the behaviour loader,
     * which loads functions, never sees it.
     */
    readonly extractor?: ModuleRef
  }
  /**
   * A cache directory the config sets itself (an absolute path), as opposed to a runner's own
   * default. Provino keeps its caches under `<cacheDirectory>/provino` when it is set, and
   * under `<rootDir>/node_modules/.cache/provino` when it isn't.
   */
  readonly cacheDirectory?: string
  /**
   * What `import.meta.env` holds in a test file (Vitest's, from `mode` and the `.env*` files),
   * as data. Absent: the runner provides none.
   */
  readonly importMetaEnv?: Readonly<Record<string, string | boolean>>
  /**
   * The project's module host (a Vite config's plugins, read by the dialect's bridge): its factory
   * ref and data, which the neutral config hands to the worker's loader as `loader.moduleHost`.
   * Absent: none.
   */
  readonly moduleHost?: SerializedModuleHost
  /** The config's keys that map onto the policy, as overrides over the dialect's own. */
  readonly policy: PolicyOverrides
}

/**
 * Reads a runner's own config: `find` it, `load` what the file gives,
 * `resolve` that the way the runner does (presets, defaults, `<rootDir>`, paths), and turn the
 * result into neutral projects. `Raw` and `Resolved` are the dialect's own shapes; the methods are
 * declared as methods, so a reader of any `Raw` and `Resolved` is a `ConfigReader`.
 * @public
 */
export interface ConfigReader<Raw = unknown, Resolved = unknown> {
  /** File names looked for in each directory, in order. */
  readonly candidates: readonly string[]
  /**
   * Finds the config for `cwd`, or the one `explicit` names (a path, or inline text where the
   * runner accepts it). `undefined` when an implicit search finds nothing; an explicit one that
   * finds nothing throws.
   */
  find(cwd: string, explicit?: string): Promise<ConfigSource | undefined>
  /** Loads the raw config the found source holds. */
  load(source: ConfigSource): Promise<Raw>
  /** Resolves the raw config as the runner does: presets, defaults, `<rootDir>` and paths. */
  resolve(raw: Raw, source: ConfigSource): Promise<ConfigReadOutcome<Resolved>>
  /** Turns the resolved config into neutral projects. */
  toNeutral(resolved: Resolved): ConfigReadOutcome<readonly NeutralProject[]>
}

/**
 * A CLI flag a dialect accepts (`-t`, `--runInBand`, …).
 * @public
 */
export interface FlagSpec {
  /** The flag as typed, with its dashes (`--runInBand`). */
  readonly name: string
  /** The short form or alias as typed, with its dashes, when there is one: `-t`, or `--alias` when it is longer than a letter. */
  readonly short?: string
  /** Whether the flag takes a value. */
  readonly takesValue: boolean
  /** What the flag does, for help text. */
  readonly description: string
}

/**
 * A module a dialect serves: `specifier` is what tests import (`@jest/globals`), `module` is
 * the facade that implements it.
 * @public
 */
export interface ApiModule {
  /** The specifier a test imports. */
  readonly specifier: string
  /** The module that implements it. */
  readonly module: string
}

/**
 * Per-dialect loader settings: mock hoisting and specifier aliases.
 * @public
 */
export interface LoaderPolicies {
  /** How mock calls move above the imports. */
  readonly hoist?: HoistPolicy
  /** Specifier → module that serves it, applied at resolve (`@jest/globals`, `vitest/*`). */
  readonly specifierAliases?: Readonly<Record<string, string>>
}

/**
 * Maps a runner's reporter name to the module that implements it.
 * @public
 */
export interface ReporterAdapter {
  /** The runner's name for the reporter. */
  readonly name: string
  /** The module that implements it. */
  readonly module: string
}

/**
 * Builds a dialect's policy from its options. Bivariant in `Options`, so every dialect is
 * assignable to `Dialect` (a dialect list holds dialects with different option types). The cost:
 * through a plain `Dialect`, the factory accepts any argument, so callers must validate
 * `config[name]` with the dialect's `options` schema before calling it.
 * @public
 */
export type DialectPolicyFactory<Options> = {
  bivarianceHack(options: Options): PolicyOverrides
}['bivarianceHack']

/**
 * What a dialect builds its injected globals from: the worker's runtime objects, which a dialect
 * module has no other way to reach (module-level state would be shared by every worker).
 *
 * `api` and `expect` are typed `object` here because their real types live in packages `types`
 * can't import: `api` is `RuntimeApi` from `@provino/core` (`runtime.api`: `describe`, `test`, the
 * hooks), and `expect` is the worker's `expect` from `@provino/expect` (`ExpectStatic`). A dialect
 * that imports those packages declares a host extending this one with the real types, and its
 * factory is still a `GlobalsFactory` (see there).
 * @public
 */
export interface GlobalsHost {
  /** Core's global API (`RuntimeApi`). */
  readonly api: object
  /** The worker's `expect`. */
  readonly expect: object
  /**
   * The registry of the file running now: a global such as `jest.resetModules` acts on it. Read it
   * when the global is called, not when the factory runs, because each file gets its own.
   */
  registry(): FileRegistry
  /**
   * The mock registry of the file running now (`MockRegistry` from `@provino/mock`; one per
   * worker under isolation `none`). Read it when the global is called, like `registry()`.
   */
  mocks(): object
  /**
   * The module-mock registry of the file running now (one per file, in every tier). Read it when
   * the global is called, like `registry()`.
   */
  moduleMocks(): ModuleMockRegistry
  /** The mock slice of the resolved policy: what a mock function built here follows. */
  readonly mockPolicy: MockPolicy
  /**
   * The fake clock of the file running now (`FakeClock` from `@provino/timers`; one per file, on
   * the environment's global, whatever the tier). Read it when the global is called, like
   * `registry()`.
   */
  timers(): object
  /** The timers slice of the resolved policy: what a timer member built here follows. */
  readonly timersPolicy: TimersPolicy
  /** The run's random seed (`SerializedProjectConfig.seed`, else one drawn when the worker booted). */
  readonly seed: number
  /**
   * The value the coordinator provided to this worker's project under `key` (`WorkerInit.provided`),
   * `undefined` for a key nothing provided. Read from the running file's own copy (a structured
   * clone, made on the file's first read) unless the worker's isolation is `none`, whose files
   * share the worker's: an object comes back as the same object within a file, and a change one
   * file makes to it reaches no other, as Vitest's fresh worker per file gives.
   */
  injectValue(key: string): unknown
  /**
   * Whether the file's environment is gone: true once its teardown has run, for code that outlives
   * the file (a late callback). Read it when the global is called.
   */
  environmentTornDown(): boolean
  /**
   * Sets the timeout a test or hook with none of its own gets, until the file that is running
   * ends (`Runtime.setDefaultTimeout`).
   */
  setDefaultTimeout(ms: number | undefined): void
  /**
   * The policy's `core.timeouts.perCall`: under `ignore` no call sets a timeout of its own, so a
   * dialect offers none of its ways to set one (the Jest dialect's global `jest` has no
   * `setTimeout`, as jest-light-runner's has none). Absent: `apply`.
   */
  readonly perCallTimeouts?: 'apply' | 'ignore'
  /**
   * The default timeout of a test, in ms: the policy's `core.timeouts.test` (Jest's `testTimeout`).
   * A dialect that shows its runner's own state to the code under test reads it.
   */
  readonly testTimeoutMs?: number
  /**
   * Whether the running file's run has begun (`Runtime.runStarted`): after collection, before the
   * first `beforeAll`. Absent on a host that cannot say.
   */
  runStarted?(): boolean
  /**
   * Sets the retry that every test with none of its own gets, until the file that is running ends
   * (`Runtime.setDefaultRetry`). `undefined` clears it.
   */
  setDefaultRetry(retry: DefaultRetry | undefined): void
  /**
   * Sets the retry of the describe block being collected (the file's root at its top level;
   * `Runtime.setDescribeRetry`). `started` once the file's run has begun.
   */
  setDescribeRetry(retry: DescribeRetry): DescribeRetryResult
  /**
   * The global of the file running now when the worker runs its files at the `realm` tier (its
   * environment's vm context), else `null`: what a dialect's own code checks a value's built-ins
   * against, and the global it reads and writes for the file, where in its runner that code runs
   * in the file's context. `null` too before the file's environment exists. Read it when the
   * global is called. Absent on a host whose files never get a realm of their own.
   */
  fileRealm?(): typeof globalThis | null
  /**
   * Calls `listener` with each file's global at the `realm` tier, once its environment is set up
   * and before its setup files load: what the dialect's runner puts on, or reads from, a context it
   * made, with the name and options of the environment the file runs on (a docblock's, or the
   * project's own). Never called at another tier. A listener that throws fails the file. Absent on
   * a host with no tiers.
   */
  onFileRealm?(
    listener: (global: typeof globalThis, environment: FileRealmEnvironment) => void,
  ): void
}

/**
 * The environment a `realm` file runs on, as `GlobalsHost.onFileRealm` hears it.
 * @public
 */
export interface FileRealmEnvironment {
  /** The environment's `name`. */
  readonly name: string
  /** The options its `setup` was given (`EnvironmentRef.options`). */
  readonly options: EnvironmentRef['options']
}

/**
 * Builds the values of a dialect's per-module bindings: given the worker's host once, it returns
 * the function the loader calls for each module that names a binding (`from` is that module).
 * Bivariant in the host, as `GlobalsFactory` is.
 * @public
 */
export type ModuleScopeFactory = {
  bivarianceHack(host: GlobalsHost): (from: string) => Readonly<Record<string, unknown>>
}['bivarianceHack']

/**
 * A dialect's per-module bindings (Jest gives each module its own `jest`, as jest-runtime's
 * `_createJestObjectFor(from)` does): the names every module's wrapper declares, and the factory
 * that builds their values, by `ModuleRef` so it loads in the worker.
 * @public
 */
export interface ModuleScope {
  /** The names each module gets its own value of. */
  readonly names: readonly string[]
  /**
   * Module specifiers the runner itself serves (Jest's `@jest/globals`, `expect`
   * and `@jest/expect`). An import of one never reaches the resolver, the mapper
   * rules or a mock: the value is the factory's result under that key, for the importing module.
   */
  readonly modules?: readonly string[]
  /**
   * The part of `modules` that yields to the project's name mapper: a rule that matches the
   * specifier takes it over, and the scope serves it only when none does. The rest of `modules`
   * is answered before the mapper (Jest's `@jest/globals`).
   */
  readonly mappable?: readonly string[]
  /** Builds the values of `names` for each module. */
  readonly factory: ModuleRef<ModuleScopeFactory>
}

/**
 * Builds a dialect's globals (`describe`, `it`, `expect`, `jest`, …) from the worker's runtime.
 * Bivariant in the host (the `DialectPolicyFactory` pattern), so a factory that declares a
 * narrower host with core's and expect's real types is still a `GlobalsFactory`. The cost: through
 * a plain `GlobalsFactory` it accepts any host, so the worker must pass the host it declares.
 * @public
 */
export type GlobalsFactory = {
  bivarianceHack(host: GlobalsHost): Readonly<Record<string, unknown>>
}['bivarianceHack']

/**
 * A dialect: the policy and API facets that make Provino behave like one runner.
 * @public
 */
export interface Dialect<Name extends string = string, Options = unknown> {
  /** The name a config's `dialect` key uses. */
  readonly name: Name
  /** The upstream version it mirrors, e.g. `'30.5'`. */
  readonly version: string
  /** Scores how well the dialect fits a project; the highest score wins. */
  readonly detect?: (context: DetectContext) => number | Promise<number>
  /** Policy values that differ from the neutral ones, or a function that builds them from the dialect's options. */
  readonly policy: PolicyOverrides | DialectPolicyFactory<Options>
  /** Validates `config[name]`. */
  readonly options?: StandardSchemaV1<unknown, Options>
  /** Reads the runner's own config files. */
  readonly configReader?: ConfigReader
  /** Parses this runner's command line into a `RunRequest`. */
  readonly cli?: CliDialect
  /** The command-line flags the runner accepts. */
  readonly flags?: readonly FlagSpec[]
  /** Modules the dialect serves to tests, such as `@jest/globals`. */
  readonly modules?: readonly ApiModule[]
  /**
   * The globals it injects: `factory` builds them in the worker (by `ModuleRef`, so a closure
   * can't be given), and `names` lists the ones it returns.
   */
  readonly globals?: {
    readonly factory: ModuleRef<GlobalsFactory>
    readonly names: readonly string[]
  }
  /** Settings for the module loader: mock hoisting and specifier aliases. */
  readonly loader?: LoaderPolicies
  /** Bindings each module gets its own value of; `names` are declared only when globals are injected. */
  readonly moduleScope?: ModuleScope
  /** Resolves the environment a test file's docblock names (Jest's `@jest-environment`), in the worker. */
  readonly environmentResolver?: ModuleRef<EnvironmentResolver>
  /** Maps the runner's reporter names to the modules that implement them. */
  readonly reporterAdapters?: readonly ReporterAdapter[]
  /** Type entry points, e.g. `'@provino/dialect-jest/globals'`. */
  readonly typeEntries?: readonly string[]
}
