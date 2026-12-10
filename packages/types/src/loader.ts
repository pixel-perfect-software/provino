// Track 2 §Types and public API: the loader contract. `@provino/loader` (B06) implements it; the
// worker, the runtime and coverage consume it. Track 2's own `Resolver`, `ResolveContext`,
// `ResolvedModule` and `TransformedModule` are not here: the loader takes Track 3's resolver and
// a `ModuleTransformer` that returns Track 3's transform record (see the package README).
import type { Context } from 'node:vm'
import type { Pragmas } from './environment.ts'
import type { IsolationTier } from './isolation.ts'
import type { FormatMapperMiss, ModulePolicy } from './policy/module.ts'
import type { Resolver } from './resolve.ts'
import type { ModuleHost, ModuleTransformer, SourceMapV3 } from './transform.ts'

/**
 * How modules are evaluated: Provino's module runner (vm) or Node's own loader hooks.
 * @public
 */
export type EngineKind = 'runner' | 'native'

/**
 * A module's format once loaded.
 * @public
 */
export type ModuleFormat = 'esm' | 'cjs' | 'json' | 'builtin' | 'addon' | 'wasm'

/**
 * A loaded module's id: an absolute path, `node:<name>`, or `provino-virtual:<id>`.
 * @public
 */
export type ModuleId = string & { readonly __brand: 'ModuleId' }

/**
 * Builds a mocked module's value.
 * @public
 */
export type MockFactory<T = unknown> = (importOriginal: () => Promise<unknown>) => T | Promise<T>

/**
 * How a module is mocked: by a factory, by redirecting to another module, by automocking, or not
 * at all (`unmock`). The policy holds the factory's result shape. The mock engine builds these; the loader
 * decides where they apply.
 * @public
 */
export type MockSpec<T = unknown> =
  | { readonly kind: 'factory'; readonly factory: MockFactory<T> }
  | { readonly kind: 'redirect'; readonly to: ModuleId }
  | { readonly kind: 'automock'; readonly spy: boolean }
  | {
      readonly kind: 'unmock'
      /** `deepUnmock`: what the module imports is real too, under automock-all (and what those import). */
      readonly deep?: boolean
    }

/**
 * The global realm a `realm`-tier file runs in (Track 8 supplies it).
 * @public
 */
export interface Realm {
  readonly global: typeof globalThis
  /** The vm context, or `null` for the main realm. */
  readonly context: object | null
  dispose(): void
}

/**
 * What the loader restores and reports after each file.
 * @public
 */
export interface LeakOptions {
  /** Default `true`. */
  readonly restoreGlobals?: boolean
  /** Default `true`. */
  readonly reportPrototypePatches?: boolean
  /** Default `false` (uses `async_hooks`). */
  readonly detectOpenHandles?: boolean
  readonly allowGlobals?: readonly (string | symbol)[]
}

/**
 * The names of a dialect's per-module bindings (Jest's `jest`): every module's wrapper declares
 * them, so they are fixed for the worker. The values come per file (`FileRegistryOptions.moduleScope`).
 * @public
 */
export interface ModuleScopeNames {
  readonly names: readonly string[]
  /** Specifiers served by the scope's values, by key, before resolution (`ModuleScope.modules`). */
  readonly modules?: readonly string[]
  /** The part of `modules` a matching name-mapper rule takes over (`ModuleScope.mappable`). */
  readonly mappable?: readonly string[]
}

/**
 * A warning the loader raises while it inlines modules for mocks (T2.6). `PROVINO_INLINE_BUDGET`:
 * one mocked module made more than `inlineBudget` modules load per file. `PROVINO_INLINE_DYNAMIC`:
 * a shared module that mocks may need to reach calls `require` with a computed specifier, which
 * the graph can't see (`level` `debug`).
 * @public
 */
export interface LoaderWarning {
  readonly code: 'PROVINO_INLINE_BUDGET' | 'PROVINO_INLINE_DYNAMIC'
  readonly level: 'warn' | 'debug'
  readonly message: string
}

/**
 * Which files a project's transforms take, as Jest's `ScriptTransformer.shouldTransform` and its
 * first-matching rule decide: a path one of `patterns` matches and none of `ignorePatterns` does.
 * Regular expressions' sources, so it crosses to a worker as data.
 * @public
 */
export interface TransformClaims {
  /**
   * A path one matches is taken by a transform: the rules' patterns, and those of a transform the
   * dialect left out because Provino's own pipeline stands in for it (Jest's default `babel-jest`).
   */
  readonly patterns: readonly string[]
  /** A path one matches is not transformed (Jest's `transformIgnorePatterns`, joined with `|`). */
  readonly ignorePatterns: readonly string[]
}

/**
 * Options for one worker's loader.
 * @public
 */
export interface LoaderOptions {
  readonly root: string
  readonly engine: EngineKind
  readonly resolver: Resolver
  readonly transformer: ModuleTransformer
  readonly policy: ModulePolicy
  /** Environment export conditions for resolution (Track 8); the call kind adds its own. Default `['node']`. */
  readonly conditions?: readonly string[]
  /**
   * Extensions whose files run as ES modules beyond `.mjs` and a `"type": "module"` package's
   * `.js` (Jest's `extensionsToTreatAsEsm`), read only under `ModulePolicy.edgeResolveKind`
   * `importer-format`. Default none.
   */
  readonly esmExtensions?: readonly string[]
  /**
   * Whether Node may load a CommonJS `node_modules` file a transform takes itself, shared by the
   * worker, when it can parse it (the fast path). `false` makes every such file a user module, so
   * its own requires go through `resolver`: for a resolver that answers what Node's `require`
   * can't (platform extensions). Default `true`.
   */
  readonly claimedNativeLoads?: boolean
  /**
   * The directories a bare name is looked up in, walking up from the importer (Jest's
   * `moduleDirectories`), as `require.resolve.paths` lists them under
   * `ModulePolicy.requireResolvePaths` `importer-relative`. Default `['node_modules']`.
   */
  readonly moduleDirectories?: readonly string[]
  /**
   * The project's custom resolver as the config names it, handed to `formatMapperMiss`. Default
   * none.
   */
  readonly resolverName?: string
  /**
   * The text of a name-mapper miss (`ModulePolicy.mapperMiss`, loaded): none means the miss is a
   * `module-not-found`.
   */
  readonly formatMapperMiss?: FormatMapperMiss
  /**
   * The project's resolver without its name-mapping rules (Jest `moduleNameMapper`, an alias),
   * given when `resolver` holds some. With `ModulePolicy.mappersReachShared`, an external whose
   * closure has an edge a rule sends to another file than Node would load is inlined from its first
   * load; this answers for Node's `import` resolution of such an edge. Default none: nothing is
   * asked.
   */
  readonly unmappedResolver?: Resolver
  /** Modules always loaded per file (Vitest `server.deps.inline`). */
  readonly inline?: readonly (string | RegExp)[]
  /**
   * The files the project's transforms take. A `node_modules` file they take (a rule's pattern
   * matches its real path and no ignore pattern does) is transformed and evaluated per file, as
   * Jest does, only when Node can't load it natively: its extension is not one Node runs as
   * JavaScript (anything but `.js`, `.cjs`, `.mjs`, `.json`, `.node`, `.wasm` or none: `.ts`,
   * `.tsx`, `.jsx`, and assets such as `.css`), it has ES module syntax in a CommonJS context
   * (`.mjs`, a `.js` under a `"type": "module"` package, or `import`/`export` in its source), or
   * its native load fails to parse (CommonJS with JSX, Flow or TypeScript syntax). Any other
   * claimed file stays shared, loaded by Node. Absent: no `node_modules` file is.
   */
  readonly transformClaims?: TransformClaims
  /**
   * Regular expressions' sources (joined with `|`, as Jest joins `transformIgnorePatterns`) for
   * the files outside `node_modules` that no transform takes: the pipeline still makes them
   * runnable, but hoists no mock call in them and checks no mock factory, as for a `node_modules`
   * file. Each must compile; the config checks them. Absent: every project file is transformed.
   */
  readonly untransformedPatterns?: readonly string[]
  /**
   * Regular expressions' sources for the files outside `node_modules` a transform takes (Jest's
   * `transform` patterns, the default entry Provino stands in for included): a project file none
   * of them matches is handled as one `untransformedPatterns` matches. Empty (Jest's
   * `transform: {}`): no project file is taken. Absent: every project file is.
   */
  readonly transformPatterns?: readonly string[]
  /**
   * How many modules inlined for one mocked module before the loader warns (`PROVINO_INLINE_BUDGET`,
   * once per mocked id per worker); it still inlines. Default 400.
   */
  readonly inlineBudget?: number
  /**
   * Where the node_modules graph is cached (T2.6): a directory, written as
   * `<dir>/graph/<key>.json`. `null` or absent keeps the graph in memory.
   */
  readonly graphCache?: string | null
  /**
   * The hash of the project's lockfile (`lockfileHash` in `@provino/transform`), which keys the
   * graph cache. `null` or absent keeps the graph in memory.
   */
  readonly lockfileHash?: string | null
  /**
   * Where V8's code cache of the loader's wrapper scripts is kept (B23e): the transform cache's
   * directory, whose `v8/` holds the packs (`openV8Pack` in `@provino/transform/v8cache`). The
   * loader reads each pack's index once, compiles a wrapper from its entry when there is one, and
   * writes the scripts it compiled itself after a test file that left at least 64 of them waiting,
   * and when it is disposed. `null` or absent compiles every script from its source: the worker
   * gives none under `--no-cache` or under coverage (V8 reports no block ranges for a function
   * restored from a code cache, T3.7).
   */
  readonly codeCache?: string | null
  /**
   * Whether V8's coverage leaves the loader's scripts out (a project module an environment loads,
   * B31): each wrapper script then opens with an empty function named `UNCOUNTED_SCRIPT_MARKER`
   * (`@provino/loader`), never called, which the V8 collector drops a script for. The file's own
   * script is compiled under the same name by the worker's loader when a test loads it, so only
   * the marker tells the two apart. Default `false`.
   */
  readonly uncountedScripts?: boolean
  /** Where the loader's warnings go. Default `process.emitWarning` with the warning's code. */
  readonly onWarning?: (warning: LoaderWarning) => void
  readonly leaks?: LeakOptions
  /** The dialect's per-module bindings (B13c Gap 2). None by default. */
  readonly moduleScope?: ModuleScopeNames
  /**
   * Whether the transformer instruments the user module at this absolute path (Istanbul coverage,
   * B23b): the loader asks it for each module it transforms, and passes the answer as the
   * request's `instrument` flag. Asked for every user module, test files included, as Jest's
   * transformer is: the filter rejects a test file unless `forceCoverageMatch` names it. Absent:
   * nothing is instrumented.
   */
  readonly shouldInstrument?: (path: string) => boolean
  /**
   * The project's module host (`ModuleHost`, made in the worker from `loader.moduleHost`): on the
   * async path (an `import`, `import()`, and every edge an `import` links), its `resolveId` is
   * asked before the resolver, and a user module's code is its `load` (else the file) through its
   * `transform` before the pipeline. A `require` and the sync path never ask it. Absent: none.
   */
  readonly moduleHost?: ModuleHost
}

/**
 * The answer to "is this import mocked?". `id` is what `ModuleMockRegistry.materialize` takes.
 * @public
 */
export type MockDecision =
  | { readonly mocked: false }
  | { readonly mocked: true; readonly id: string }

/**
 * Options for one `ModuleMockRegistry.register` call.
 * @public
 */
export interface ModuleMockRegisterOptions {
  /** The file that made the call (absolute): the specifier resolves from here. */
  readonly from: string
  /** The module need not exist. Under `requireVirtualFlag: false` a missing module is virtual anyway. */
  readonly virtual?: boolean
}

/**
 * Options for a `LoadActual` call.
 * @public
 */
export interface LoadActualOptions {
  /**
   * Load in a scratch layer: a fresh instance map for the module and everything it loads, dropped
   * afterwards, so the real load leaves nothing behind in the file's registry (automock's real
   * load, as Jest's `_generateMock` swaps its registries).
   */
  readonly scratch?: boolean
  /**
   * Load synchronously whatever `ModulePolicy.actual` says (`require` semantics: a graph with
   * top-level await throws `ERR_REQUIRE_ASYNC_MODULE`): a mock reached on the sync path under
   * `syncMocks: 'settle'`.
   */
  readonly sync?: boolean
  /**
   * Give `require`'s view on the async path too (a CommonJS module's `module.exports`, a JSON
   * file's value, an external's required value), still waiting for a graph that awaits. Under
   * `syncMocks: 'settle'` a mock is built from this one shape whichever edge asks first
   * (`ModuleMockRegistry.moduleValueFile`).
   */
  readonly moduleValue?: boolean
}

/**
 * Options for `ModuleMockRegistry.materialize`.
 * @public
 */
export interface MaterializeOptions {
  /**
   * The edge asking is synchronous (a `require`) and the policy settles mocks there
   * (`ModulePolicy.syncMocks: 'settle'`): a factory whose result is no thenable is the module at
   * once, shaped as the async path shapes it, and an automock or manual mock loads through the sync
   * actual path. A factory that returns a thenable still gives a Promise, which the edge refuses.
   */
  readonly sync?: boolean
}

/**
 * Loads a module's real exports by its id (a manual mock's file too), bypassing the mock of that
 * module only: what it imports still goes through `decide`. Synchronous, or a Promise, as
 * `ModulePolicy.actual` says.
 * @public
 */
export type LoadActual = (id: string, importer: string, options?: LoadActualOptions) => unknown

/**
 * One test file's module-mock registry (`@provino/mock` implements it). The loader asks
 * `decide` on every import, `require` and `import()` edge and `materialize` for a mocked id; the
 * registry owns everything between (registrations, `__mocks__`, the factory's result, automock,
 * the isolation overlay).
 * @public
 */
export interface ModuleMockRegistry {
  /**
   * `jest.mock`/`vi.mock`/`unmock` and their `do` forms. Resolves at once (kind `mock`) and
   * throws the dialect's `module-missing` text for a missing module without `virtual`, under
   * `requireVirtualFlag`.
   */
  register(specifier: string, spec: MockSpec, options: ModuleMockRegisterOptions): void
  /**
   * Whether an import edge is mocked: explicit unmock, explicit registration, automock-all, root
   * `__mocks__` (when `rootMocksAutoApply`). `specifier` is the text as written, for the root-mock
   * name and, under `ModulePolicy.rootMockKey: 'mock-name'`, the key of a mock call on that name. `importerFormat` is how the importer runs (`esm` for an ES module; absent is
   * CommonJS), which `ModulePolicy.rootMocksImporters` reads. With nothing registered, automock off
   * and no root mock, it returns before any lookup.
   */
  decide(
    resolvedId: string,
    importer: string,
    kind: 'esm' | 'cjs' | 'builtin',
    specifier?: string,
    importerFormat?: 'esm' | 'cjs',
  ): MockDecision
  /** The same for a specifier that didn't resolve: a virtual module, or a root-mocked package that isn't installed. */
  decideUnresolved(
    specifier: string,
    importer: string,
    importerFormat?: 'esm' | 'cjs',
  ): MockDecision
  /**
   * The mock's value, built once and cached (per isolation overlay). A Promise under
   * `awaitFactory`, or when `loadActual` returns one, unless `options.sync` settles it at once.
   */
  materialize(id: string, options?: MaterializeOptions): unknown
  /**
   * Under `syncMocks: 'settle'`: the file whose `require` value the mock `materialize` gives
   * for `id` was built from (an automock's module, a manual mock's or a redirect's file), so an
   * `import` edge sees it as an `import` of that file would; `null` when the value is no module
   * value (a factory's result is its namespace already). Optional: without it every value is
   * served as it is.
   */
  moduleValueFile?(id: string): string | null
  /**
   * The mocked value of `specifier` as `from` names it, whether or not it is registered: the
   * registration's, else the manual mock, else an automock (`jest.requireMock`, `vi.importMock`).
   */
  mockFor(specifier: string, from: string): unknown
  /** An automock of the real module `specifier` names, loaded in a scratch layer and not cached (`jest.createMockFromModule`). */
  createMockFromModule(specifier: string, from: string): unknown
  /** `resetModules()`: drops cached values when the module registry owns them (`mockValueOwner`). */
  onResetModules(): void
  /**
   * Registers a function that runs on every automock built from now on, with the module's resolved
   * id and the mock, and returns the mock to use (`jest.onGenerateMock`). They run in the order
   * registered, each on the previous one's result.
   */
  onGenerateMock(callback: (moduleId: string, moduleMock: unknown) => unknown): void
  /** Turns automock-all on or off (`enableAutomock`/`disableAutomock`); starts at `policy.automock`. */
  setAutomock(enabled: boolean): void
  /** Opens `isolateModules`'s overlay; throws the dialect's `nested-isolation` text if one is open. */
  enterIsolation(caller?: string, other?: string): void
  /** Closes the overlay `enterIsolation` opened. */
  exitIsolation(): void
  /**
   * Whether anything can be mocked now: a registration, automock-all, or root mocks to apply
   * (`decide`'s fast path, inverted). The loader scans no module graph while it is `false`.
   */
  active(): boolean
  /**
   * A number that changes whenever what `decide` answers can change: a registration, an unmock,
   * automock turned on or off, or `resetModules` clearing the registrations. A caller may keep a
   * verdict it got from `decide` for as long as this holds the same value.
   */
  generation(): number
  /** Forgets everything; further calls throw. Calling it again does nothing. */
  dispose(): void
}

/**
 * What the loader hands a file's module-mock factory: its own real-module loader and the
 * worker's resolver, so the registry resolves registrations as the loader resolves imports.
 * @public
 */
export interface ModuleMocksContext {
  readonly loadActual: LoadActual
  readonly resolver: Resolver
  /** The loader's resolution conditions. */
  readonly conditions: readonly string[]
}

/**
 * Builds a file's module-mock registry. The worker supplies it, because the registry also needs
 * the mock slice and the file's mock-function registry, which the loader never reads.
 * @public
 */
export type ModuleMocksFactory = (context: ModuleMocksContext) => ModuleMockRegistry

/**
 * The values of the dialect's per-module bindings for the module `from`, by name
 * (`LoaderOptions.moduleScope.names`). Called once per module that names a binding.
 * @public
 */
export type ModuleScopeValues = (from: ModuleId) => Readonly<Record<string, unknown>>

/**
 * Where a file's isolation tier can come from (T2.11): the project's setting, the file's own
 * `@provino-isolate` docblock pragma, and a tier learned from an earlier run. The project's setting
 * is the floor: a file may raise its tier and never lowers it.
 * @public
 */
export interface TierSources {
  /** The project's tier: its config, else the policy's default for its environment. */
  readonly configured: IsolationTier
  /** The file's docblock pragmas (`Pragmas`): `provino-isolate` names a tier. */
  readonly docblock?: Pragmas
  /** The tier an earlier run's leak report earned the file (the results cache's `FileHistory.tier`). */
  readonly learned?: IsolationTier
}

/**
 * Which of `TierSources` a file's tier came from: the project's `config`, the `docblock`, or what
 * the run `learned`. When two name the same tier, the one that comes first in that list.
 * @public
 */
export type TierSource = 'config' | 'docblock' | 'learned'

/**
 * The tier `tierFor` chose, and what it had to say about the sources. `process` means a fresh
 * worker for the file, which the coordinator decides (the pool key), not the loader.
 * @public
 */
export interface TierChoice {
  readonly tier: IsolationTier
  readonly source: TierSource
  /** A pragma value that names no tier: the file keeps the tier the other sources gave it. */
  readonly warnings: readonly string[]
}

/**
 * Options for one test file's registry. The `process` tier is a pool decision (Track 9), so it
 * never reaches the loader.
 * @public
 */
export interface FileRegistryOptions {
  readonly tier: Exclude<IsolationTier, 'process'>
  readonly realm?: Realm
  /**
   * The file's module-mock registry, built when the file registry is. Without one nothing is
   * mocked and `registerMock` throws `LOADER_NO_MODULE_MOCKS`. Every tier gets one per file.
   */
  readonly moduleMocks?: ModuleMocksFactory
  /**
   * The text of the file, when the caller has read it already: the loader evaluates it for the
   * file's own load instead of reading the file again. It must be the file's bytes decoded as UTF-8.
   * A worker pre-read only: another `FileRegistry` may ignore it.
   */
  readonly entrySource?: string
  /** The per-module bindings' values. Without it, a module that names a binding sees the global of that name. */
  readonly moduleScope?: ModuleScopeValues
  /**
   * The file's own `process`, which a module's `require('process')`, `require('node:process')` and
   * `import … from 'node:process'` get in place of the worker's: asked at each such edge, since
   * the file's environment makes the copy after its registry exists. Without it, or while it
   * answers `undefined`, the builtin is the worker's own object, whatever the global `process`
   * holds.
   */
  readonly fileProcess?: () => object | undefined
  /**
   * Under the `realm` tier, the file's vm context, asked at each evaluation (the environment makes
   * it after the registry exists). Without it, or while it answers `undefined`, modules evaluate in
   * the worker's own realm.
   */
  readonly context?: () => Context | undefined
  /** Prototype only (B31 Phase 1): count the file's module evaluations and their time. */
  readonly profile?: boolean
}

/**
 * What a `realm`-tier file registry counted under `FileRegistryOptions.profile` (prototype only).
 * @internal
 */
export interface RealmEvaluationProfile {
  readonly evaluations: number
  readonly evaluationUs: number
}

/**
 * What `FileRegistry.registerMock` takes besides the spec.
 * @public
 */
export interface RegisterMockOptions {
  /** The module need not exist (Jest's `{ virtual: true }`). */
  readonly virtual?: boolean
  /** Whether the call is a hoisted form (`jest.mock`, `vi.mock`), not a `do` form. */
  readonly hoisted?: boolean
}

/**
 * A compiled script, reported so coverage can map V8's URLs back to sources (Track 8).
 * @public
 */
export interface CompiledModuleEvent {
  readonly id: ModuleId
  /** The vm `filename`: what V8 coverage reports. */
  readonly scriptUrl: string
  /** Wrapper characters before user code on line 1. */
  readonly wrapperColumnOffset: number
  readonly map: SourceMapV3 | null
  readonly thirdParty: boolean
  /** The transform cache key of this exact variant of the module; empty for a JSON module. */
  readonly transformKey: string
}

/**
 * A compiled module as coverage needs it: the code V8 saw and how to map back.
 * @public
 */
export interface CompiledModuleInfo {
  readonly path: string
  /** The transformed code, without the wrapper. */
  readonly code: string
  /** Characters the wrapper put before `code` on line 1. */
  readonly wrapperLength: number
  /** Composed back to the source file. */
  readonly map: SourceMapV3 | null
  readonly transformKey: string
}

/**
 * What a file's teardown found and undid.
 * @public
 */
export interface LeakReport {
  /** What the teardown put back. */
  readonly restored: readonly string[]
  /** Prototype patches the file made. */
  readonly prototypePatches: readonly string[]
  /** Listeners the file added and did not remove. */
  readonly listenersAdded: readonly string[]
  /** Resources still open when the file ended. */
  readonly activeResources: readonly string[]
  /** Modules loaded inline so a mock could reach them. */
  readonly inlinedForMocks: readonly ModuleId[]
}

/**
 * One test file's module registry.
 * @public
 */
export interface FileRegistry extends Disposable {
  /** Path of the test file this registry belongs to. */
  readonly file: string
  /** The isolation tier the file runs at. */
  readonly tier: Exclude<IsolationTier, 'process'>
  /**
   * With no `parent`, the runner loading a setup or test file: that module itself is never mocked
   * (its imports are). With a `parent`, an import from that module, through `decide`.
   */
  import<T = unknown>(
    specifier: string,
    parent?: ModuleId | null,
    evaluated?: () => void,
  ): Promise<T>
  /** Sync; throws `ERR_REQUIRE_ASYNC_MODULE` for a graph with top-level await. No `parent` as for `import`. */
  require<T = unknown>(specifier: string, parent?: ModuleId | null): T
  /**
   * The real module, bypassing the mock of that module only; what it loads still goes through
   * `decide`, as in Jest. An ES module comes as its exports' view (`ModulePolicy.interopDefault`).
   */
  requireActual<T = unknown>(specifier: string, parent?: ModuleId | null): T
  /** Imports the real module, bypassing the mock of that module only. */
  importActual<T = unknown>(specifier: string, parent?: ModuleId | null): Promise<T>
  /**
   * The dialects' mock facades call these, from the module that made the call (`parent`, else the
   * test file). Under tier `none` `registerMock` throws `LOADER_MOCK_ISOLATION_NONE`: every file
   * of the worker shares one module graph, which no mock can be right for.
   */
  registerMock<T>(
    specifier: string,
    parent: ModuleId | null,
    spec: MockSpec<T>,
    options?: RegisterMockOptions,
  ): void
  /** Removes the mock registered for `specifier`. */
  unregisterMock(specifier: string, parent: ModuleId | null): void
  /** Forgets every module instance, and the module-mock values the module registry owns. */
  resetModules(): void
  /**
   * Forgets the instance of the user module `specifier` resolves to (from `parent`, else the test
   * file), so the next import or require evaluates it again. Its dependencies keep their
   * instances, and so do modules that already imported it. A specifier that resolves to a
   * node_modules package, a builtin or nothing is left alone.
   */
  invalidate(specifier: string, parent?: ModuleId | null): void
  /** A fresh instance map and module-mock overlay for `fn`'s loads. */
  isolateModules<R>(fn: () => R): R
  /** Like `isolateModules`, for an async callback. */
  isolateModulesAsync<R>(fn: () => Promise<R>): Promise<R>
  /** For affected-test selection. */
  loadedModules(): readonly ModuleId[]
  /**
   * The objects a file's own code reaches through its `require` and `import` (what a leaked
   * function of the file would keep alive): they must be unreachable after `dispose` and the
   * file's end, which is what `--detectLeaks` checks. A registry that has none of its own leaves
   * this out, and the registry itself is the target.
   */
  leakTargets?(): readonly object[]
  /** Prototype only (B31 Phase 1): what `FileRegistryOptions.profile` counted. */
  realmProfile?(): RealmEvaluationProfile | undefined
  [Symbol.dispose](): void
  /** Ends the file's registry, undoing what it patched, and reports what it found. */
  dispose(): LeakReport
}

/**
 * One worker's loader: it creates a registry per test file.
 * @public
 */
export interface Loader extends Disposable {
  readonly engine: EngineKind
  createFileRegistry(testFile: string, options: FileRegistryOptions): FileRegistry
  /** The tier a file runs at: `tierFor` of `@provino/loader`. */
  tierFor(testFile: string, sources: TierSources): TierChoice
  /** Every compiled script, for V8 coverage. Returns an unsubscribe function. */
  onModuleCompiled(listener: (event: CompiledModuleEvent) => void): () => void
  getSourceMap(id: ModuleId): SourceMapV3 | null
  /**
   * Forgets the records of these modules (absolute paths), so the next load of one reads and
   * compiles it again. Watch mode calls it with the paths that changed since the worker's last
   * file.
   */
  dropRecords(paths: readonly string[]): void
  /**
   * The compiled module V8 knows by this script URL (the module's path), or `null` for one that
   * was never compiled in this worker. Absent from a loader that does not report coverage.
   */
  compiledModule?(url: string): CompiledModuleInfo | null
  /**
   * Watches each shared external's first native load in this worker from a user module or the
   * runner (`ModulePolicy.reevaluateHookingExternals`; never called when it is `false`). A load
   * started while another is watched is part of that one. Returns an unsubscribe function.
   */
  watchExternalLoads(watcher: ExternalLoadWatcher): () => void
  /**
   * The node_modules files this worker learned to evaluate per file since the last call, because a
   * watched load read a per-file global (each such external and the files its load evaluated), as
   * absolute paths, each once. Not the ones `reevaluateExternals` gave it: the caller has those.
   */
  takeLearnedExternals(): readonly string[]
  /**
   * Adds node_modules files (absolute paths) to evaluate per file from the next file on, such as a
   * set an earlier run learned. Ignored unless `ModulePolicy.reevaluateHookingExternals` is on.
   */
  reevaluateExternals(paths: readonly string[]): void
  /**
   * The user modules of the `none` tier's shared registry, for the worker's shared-state check
   * (B29b). Absent from a loader that has no such tier (the coordinator's).
   */
  sharedModules?(): SharedModules
}

/**
 * One user module of the `none` tier's shared registry, as it is now.
 * @public
 */
export interface SharedModule {
  readonly id: ModuleId
  /**
   * What the module exports: a CommonJS module's `module.exports` as it is now (the module's own
   * value, whose accessors and proxy traps are user code); an ES or JSON module's exports object,
   * the loader's, whose own bindings are getters that run no user code.
   */
  readonly exports: unknown
  /** Whether `exports` is the loader's own object (an ES or JSON module), not the module's. */
  readonly esm: boolean
  /**
   * The keys of an ES module's exports that `export * from` added: each one's getter reads the
   * other module's value, a CommonJS module's own getter included, so it is compared by its
   * descriptor and never called. Empty for any other module.
   */
  readonly reexports: ReadonlySet<string>
}

/**
 * The `none` tier's shared registry of one loader: never a `node_modules` file, never an
 * `isolateModules` layer or an automock's scratch load, only the instances every file shares.
 * @public
 */
export interface SharedModules {
  /**
   * The user module `id` as the shared registry holds it now, once it has finished evaluating;
   * `undefined` for any other id (a `node_modules` file, one not loaded, one still evaluating).
   */
  get(id: ModuleId): SharedModule | undefined
  /**
   * Hears each user module the shared registry finishes evaluating from now on (once per
   * evaluation: a module evaluated again, after `invalidate` or `resetModules`, is heard again).
   * A listener that throws is ignored: the module has evaluated. Returns the function that stops
   * it. With no listener the registry calls nothing.
   */
  onEvaluated(listener: (module: SharedModule) => void): () => void
  /**
   * Watches each external's first native `require` by the shared registry, as
   * `Loader.watchExternalLoads` does for the other tiers (which never open a window in the shared
   * registry: a window there learns which externals to evaluate per file, and the shared registry
   * evaluates none per file). What an end returns is ignored: nothing is learned. An external a
   * file first `import`s natively (`interopDefault: 'node'`'s preload) opens no window. A watcher
   * that throws is ignored. Returns the function that stops it.
   */
  watchExternalLoads(watcher: ExternalLoadWatcher): () => void
}

/**
 * Watches one shared external's first native load (D127): called with its path as the load starts,
 * it returns the call that ends the watch, which says whether the load read a per-file global (a
 * test global or one the file's environment installed), or `null` when it does not watch this load
 * (no file is running). The end call is made whether or not the load threw.
 * @public
 */
export type ExternalLoadWatcher = (path: string) => (() => boolean) | null

/**
 * The signature of `createLoader` in `@provino/loader`.
 * @public
 */
export type CreateLoader = (options: LoaderOptions) => Loader
