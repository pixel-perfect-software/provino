import type { Behaviour } from './behaviour.ts'

/**
 * Error texts the module-mock registry prints, by message code. `@provino/mock` defines the codes
 * (`module-missing`, `factory-not-object`, `missing-factory-export`, `nested-isolation`, ...) and
 * the neutral text; a dialect's value overrides any of them. `{specifier}`, `{from}`, `{name}`
 * and `{raw}` are filled in.
 * @public
 */
export interface ModuleMessages {
  readonly [code: string]: string
}

/**
 * What a name-mapper rule that matched with no target resolving gives the dialect to word:
 * `specifier` as written, `rule` the rule's regular expression as text, `declared` the targets as
 * configured, `tried` what each resolved to, and `resolver` the project's custom resolver (as the
 * config names it; `undefined` when there is none).
 * @public
 */
export interface MapperMiss {
  /** The specifier as written. */
  readonly specifier: string
  /** The matching rule, as text. */
  readonly rule: string
  /** The rule's targets as configured. */
  readonly declared: readonly string[]
  /** What each target resolved to. */
  readonly tried: readonly string[]
  /** The project's custom resolver as configured, or `undefined`. */
  readonly resolver: string | undefined
}

/**
 * The text of a name-mapper miss. A behaviour, not a template: how a list of targets is laid out
 * is the runner's.
 * @public
 */
export type FormatMapperMiss = (miss: MapperMiss) => string

/**
 * The `module` slice, read by `@provino/loader` and `@provino/mock`: module
 * mocks, interop and registry resets.
 *
 * Hoisting is per dialect, not here: see `Dialect.loader.hoist`.
 * @public
 */
export interface ModulePolicy {
  // research: track-01 L207, track-04 L308
  /**
   * What a `jest.mock`/`vi.mock` factory returns.
   * Jest: `module-value` (returns `module.exports`). Vitest: `namespace` (needs `default`).
   */
  readonly factoryShape: 'module-value' | 'namespace'
  // research: track-02 L453, track-04 L311
  /**
   * Whether root `__mocks__` beside `node_modules` apply without a mock call. Jest: `true`. Vitest: `false`.
   */
  readonly rootMocksAutoApply: boolean
  // Jest: jest-runtime applies a `__mocks__` file with no mock call only in its CommonJS loader
  // (`CjsLoader.requireModule`); its ES module loader serves explicit mocks alone.
  /**
   * Which importers a `__mocks__` file applies to without a mock call, under `rootMocksAutoApply`.
   * `commonjs`: only a module run as CommonJS (an `import` a transform turned into `require`
   * counts); a module run as an ES module gets the real package. `any`: every importer.
   * Jest: `commonjs`. Vitest and neutral: `any` (nothing reads it while `rootMocksAutoApply` is
   * `false`).
   */
  readonly rootMocksImporters: 'any' | 'commonjs'
  // Jest: jest-resolve `getModuleID` (30.5.2, build/index.js): a name with a `__mocks__` file has the
  // mock file as its id, whatever copy an importer's `require` resolves to.
  /**
   * What a mock call (`mock`, `doMock`, `unmock`) on a bare name that has a root `__mocks__` file is
   * keyed by. `mock-name`: the name, so the call reaches every importer that asks for the name,
   * including a package whose own `require` resolves to another installed copy. `file`: the file the
   * name resolves to from the caller, so an importer whose `require` resolves to another file is
   * not reached. A name with no root mock is keyed by file under either value. Read only under
   * `rootMocksAutoApply`. Jest: `mock-name`. Vitest and neutral: `file`.
   */
  readonly rootMockKey: 'file' | 'mock-name'
  // research: track-01 L209
  /** Whether every module is automocked. Jest: `false`. Vitest: n/a (`false`). */
  readonly automock: boolean
  // research: track-01 L210
  /** How the real module is loaded inside a mock. Jest: `sync-require`. Vitest: `async-import`. */
  readonly actual: 'sync-require' | 'async-import'
  // research: track-01 L213
  /** Whether the module registry resets between tests. Jest: `false`. Vitest: `false`. */
  readonly resetModulesBetween: boolean
  // research: track-01 L214
  /** Whether CJS globals (`require`, `module`, `__dirname`) are injected. Jest: `true`. Vitest: `true`. */
  readonly injectCjsGlobals: boolean
  /**
   * What a CommonJS module's `module.require` is. `own`: the module's own `require`, the very
   * function its wrapper gets, as an own property that doesn't enumerate. `none`: the object has
   * no `require`. Jest: `own`. Vitest: `none`. Neutral: `own`.
   */
  readonly moduleRequire: 'own' | 'none'
  // research: track-02 L452 (mod corpus agrees for both)
  /**
   * The module shapes the runner hands out, `babel` (modules compiled by Babel's CommonJS interop)
   * or `node` (Node's ES namespaces). It decides:
   * - `import x from 'cjs'`: `exports.default` when the value has `__esModule` (`babel`), else
   *   `module.exports` (always, for `node`);
   * - a CommonJS value seen as a namespace: `default` first and then the value's own keys (`babel`;
   *   a value with `__esModule` is its own namespace), or every key sorted by name with `default`
   *   among them and `Symbol.toStringTag` `Module` (`node`);
   * - a source ES module's exports (`requireActual`, `importActual`, what an automock walks): a
   *   non-enumerable `__esModule` and the names sorted (`babel`), or a `Module` namespace in source
   *   order (`node`).
   *
   * Jest: `babel`. Vitest: `node`.
   */
  readonly interopDefault: 'babel' | 'node'
  // research: track-02 L454
  /** Whether `resetModules()` also clears registered mocks. Jest: `false`. Vitest: `false`. */
  readonly resetModulesClearsMocks: boolean
  // research: track-04 L309
  /** Whether a mock factory's promise is awaited. Jest: `false`. Vitest: `true`. */
  readonly awaitFactory: boolean
  /**
   * A mocked module reached on the sync path (a `require`, or an ES module a `require` evaluates)
   * when `awaitFactory` would make it a Promise. `settle`: a factory whose result is no thenable is
   * the module at once, and an automock or manual mock loads through the sync actual path; a
   * factory that returns a thenable, or a graph with top-level await, is still refused by name.
   * `refuse`: every such mock is refused ("its mock is asynchronous"). Provino's own key, read
   * only under `awaitFactory`. Neutral: `settle`. Jest and Vitest: `refuse` (nothing changes there).
   */
  readonly syncMocks: 'settle' | 'refuse'
  // research: track-04 L310 B14 records the values.
  /** Reading an export the factory didn't return. Values are not recorded yet. */
  readonly missingFactoryExport: 'undefined' | 'throw'
  // research: track-04 L313
  /** Whether mocking a module that doesn't exist needs a `virtual` flag. Jest: `true`. Vitest: `false`. */
  readonly requireVirtualFlag: boolean
  /**
   * Whether a mock can stand in for a relative path that isn't on disk. When `false`, the mock is
   * accepted but importing the path fails with the `unresolved-relative-mock` text; a bare name is
   * unaffected. Jest: `true` (with `virtual`). Vitest: `false`. research: mod corpus `mod-missing`,
   * `mod-virtual`, `mod-virtual-static`
   */
  readonly virtualRelative: boolean
  /**
   * Who owns the value a mock factory built, which decides two things at once:
   * - `module-registry` (Jest): the value lives in the module registry
   *   (`ModuleRegistries.mockRegistry`), so `resetModules()` clears it and the factory runs again
   *   on the next load, while registering an id again leaves it: the next load still sees the first
   *   factory's value until a reset.
   * - `registration` (Vitest): the value lives on the registered mock
   *   (`ManualMockedModule.cache`), so registering an id again replaces it with the new
   *   registration's, while `resetModules()` skips mocks (`/^mock:/`) and keeps it.
   *
   * Jest: `module-registry`. Vitest: `registration`. Recorded by `mod-reregister` and
   * `mod-reset-modules` (Jest 30.5.2, Vitest 5.0.5).
   */
  readonly mockValueOwner: 'module-registry' | 'registration'
  /**
   * What a synchronous mock factory that asks for its own module (directly, or through a module it
   * loads, such as the actual module that requires the mocked one) gets:
   * - `throw`: a `MockError` `circular-mock` naming the module.
   * - `re-enter`: the factory runs again for the inner request, as a require cycle would load the
   *   module again. The value is stored after each run returns, so the outer run's value is the one
   *   later loads get, and the inner run sees whatever the cycle gives (an actual module still
   *   loading is its partly filled exports). A factory that asks for itself with no end overflows
   *   the stack.
   *
   * Read only for a factory that is not awaited: under `awaitFactory` a factory that asks for its
   * own module always gets the `circular-mock` error (awaiting itself would never settle).
   *
   * Jest: `re-enter`, as jest-runtime's `requireMock` runs the factory with no guard and sets
   * the mock registry after it returns; recorded by `module/mock-factory-reentry` (Jest 30.5.2).
   * Vitest and neutral: `throw`.
   */
  readonly mockFactoryReentry: 'throw' | 're-enter'
  // research: track-04 L314
  /**
   * How an automock is built: from module metadata (`metadata`), or by walking the exports deeply
   * (`deep`). The values name the behaviour, never a runner. Jest: `metadata`. Vitest: `deep`.
   */
  readonly automockShape: 'metadata' | 'deep'
  /**
   * The kind a mock call's specifier resolves as, which decides the package `exports` conditions
   * it is looked up with: `require` (the `require` condition) or `import` (the `import` one). A
   * package that only has the other condition is not found, and a mock of it is refused or
   * treated as a virtual one by `requireVirtualFlag`. Jest: `require`. Vitest: `import`.
   * Recorded by `mod-conditions` (Jest 30.5.2, Vitest 5.0.5).
   */
  readonly mockResolveKind: 'require' | 'import'
  // T11.16 records the Vitest value.
  /**
   * The kind a module's edges resolve as, which decides the package `exports` conditions they are
   * looked up with. `as-written`: each edge is its own kind, an `import` or `import()` adds the
   * `import` condition and a `require` the `require` one. `importer-format`: every edge of a module
   * takes the kind of the module it is in, `import` for one the runner runs as an ES module and
   * `require` for any other, whatever its syntax; a module runs as an ES module when Node has
   * `vm.SyntheticModule` (`--experimental-vm-modules`) and the file is `.mjs`, a `.js` file whose
   * nearest `package.json` has `"type": "module"`, or has an extension in the loader's
   * `esmExtensions`. `import.meta.resolve` keeps its own kind under either. An edge that finds no
   * file under its importer's kind (a package with only an `import` entry) is not found, as in
   * Jest, so a virtual mock or a name mapper can still stand in for it; `provino` itself has a
   * `default` entry beside its `import` one for that reason.
   *
   * Jest: `importer-format`, as jest-runtime resolves every edge of a module it runs as CommonJS
   * with its CJS conditions (an `import` its transform turned into `require` too) and every edge of
   * an ES module with its ESM ones (`jest-runtime` `internals/Resolution.ts`, `shouldLoadAsEsm` in
   * `jest-resolve`); recorded by `env/conditions-import-node`, `-jsdom`, `-custom` and `-esm`
   * (Jest 30.5.2). Vitest: `as-written`, not recorded yet. Neutral: `as-written` (speed: no format
   * lookup per importer).
   */
  readonly edgeResolveKind: 'as-written' | 'importer-format'
  // T11.16 records the Vitest value.
  /**
   * Whether an edge's lookup adds the `module-sync` export condition (a dual package's entry an ES
   * module and `require(esm)` can both load). `never`: no edge adds it. `import-and-sync-require`:
   * an edge that resolves as `import` (an `import`, `import()` or `import.meta.resolve`, and every
   * edge of a module run as an ES module under `edgeResolveKind: 'importer-format'`) adds it, and
   * one that resolves as `require` adds it only when the runtime can evaluate an ES module graph
   * synchronously (`vm.SourceTextModule.prototype.hasAsyncGraph`: Node 24.9 and later, under
   * `--experimental-vm-modules`). A mock registration resolves by the same rule, so its id is the
   * edge's.
   *
   * Jest: `import-and-sync-require`, as jest-runtime builds its ESM conditions with `module-sync`
   * and its CJS ones with it only when `supportsSyncEvaluate` (`internals/Resolution.ts` lines 35-48,
   * `nodeCapabilities.ts`); recorded by `env/conditions-import-module-sync` (Jest 30.5.2). Vitest:
   * `never`, not recorded yet. Neutral: `never` (speed: no capability probe, as before).
   */
  readonly moduleSyncCondition: 'never' | 'import-and-sync-require'
  /**
   * What evaluates a project's setup and test files. `runner`: Provino's module runner, with a
   * module registry per file, mocks on every edge, the transform pipeline and the policy's
   * resolution and interop. `native`: Node's own `import()`, with no registry, mock, transform or
   * per-module binding: a test file is imported again for every file (a fresh URL), and everything
   * it imports is Node's, resolved, interpreted and cached as Node does for the whole worker. A
   * setup file is imported once per worker. Every other key of this slice that decides an edge is
   * not read under `native`.
   *
   * Provino's own key: `runner` for both dialects and neutral. A Jest config whose `runner` is
   * `jest-light-runner` gets `native` from the Jest config reader, as that runner imports each
   * test file natively (recorded: `cli/light-runner-modules`, held by `provino`'s
   * `jest-light-runner.test.ts`).
   */
  readonly engine: 'runner' | 'native'
  /**
   * Whether the loader makes a module of its own for an asset or style file a project imports
   * (`import logo from './logo.svg'`, `import './app.css'`) instead of failing the file with
   * `TRANSFORM_UNSUPPORTED_FILE`. `off`: such a file is not a module, as before. `built-in`: an
   * asset (an image, media, font, `.webmanifest`, `.pdf` or `.txt` file) is a module whose default
   * export is its URL as Vite's dev server writes it (`/src/logo.svg`, or `/@fs/<path>` outside
   * the root), a style file (`.css`, `.scss`, `.module.css`, ...) an empty one, and a CSS module's
   * default export an object that answers each name with itself. Neither is transformed, cached
   * or instrumented, and a mock still decides first.
   *
   * Provino's own key (no ground truth applies): `built-in` for a project with no dialect,
   * `off` for both dialects (Jest maps such files with `moduleNameMapper`, and real Vitest hands
   * them to Vite). Neutral: `off`.
   */
  readonly assetImports: 'off' | 'built-in'
  /**
   * Whether a mock reaches the modules in `node_modules` that import the mocked one. When
   * `true`, a package whose imports lead to a module the file mocks is loaded per file through that
   * file's registry (inlined), so the mock reaches it; the next file sees the shared module. When
   * `false`, such a package stays shared, loaded natively, and sees the real module.
   *
   * Jest: `true`, as jest-runtime's registry loads every module, node_modules included, through
   * `requireModuleOrMock`. Vitest: `false`, as externalized dependencies load natively. Recorded
   * by `mod-shared-dep` and `mod-shared-dep-root` (Jest 30.5.2, Vitest 5.0.5), and with no module
   * reset by `mod-shared-dep-no-reset` (Jest 30.5.2). Neutral: `true`.
   */
  readonly mocksReachShared: boolean
  // T11.16 records the Vitest value.
  /**
   * Whether the project's name-mapping rules (Jest `moduleNameMapper`) reach the requests of the
   * packages in `node_modules` that load natively. When `true`, a package whose own imports, or
   * those of any package it loads, a mapping rule sends to another file than Node would load is
   * loaded per file through the file's registry (inlined) from its first load, so its imports get
   * the mapped module the test file gets. A rule that maps a name to the file Node would load
   * anyway (`^react$` to the project's own `react`) inlines nothing. The package such a rule sends
   * a request to is loaded per file too, with the files of its own package, so a package that
   * requires the mapped name, evaluated again in every file, never writes into a copy an earlier
   * file left behind; where the policy evaluates externals per file, a dependency only the mapped
   * package imports joins from the worker's second file. When `false`, such a package stays
   * shared, loaded natively, and Node resolves its imports without the rules.
   *
   * Jest: `true`, as jest-resolve applies `moduleNameMapper` to every module's requests,
   * `node_modules` included, and jest-runtime evaluates every module again in each test file;
   * recorded by `module/mapper-reach-shared` and `module/mapper-reach-target-per-file` (Jest
   * 30.5.2). Vitest:
   * `false`, as an externalized dependency loads through Node, not recorded yet. Neutral: `true`
   * (a package that loaded the unmapped module beside the mapped one the test gets would be two
   * copies of it; a rule that changes nothing costs nothing).
   */
  readonly mappersReachShared: boolean
  // D221.
  /**
   * Whether a shared node_modules package that reads a per-file global while it first loads is
   * evaluated again in each later test file. When `true`, the worker watches each
   * package's first native load from a user module or the runner: one that reads a test global
   * (a hook, `jest`, `expect`, …) or a global the file's environment installed (`document`,
   * `window`, …) is, with the modules that load did, loaded through each later file's registry
   * (inlined), so its top-level code binds that file's globals. What a worker learns is kept in the
   * results cache. When `false`, every such package stays shared, loaded natively once per worker.
   * A no-op under isolation `none`, where no file is evaluated again by design.
   *
   * Jest: `true`, as jest-runtime evaluates node_modules again in every test file's registry;
   * recorded by `ecosystem/rtl-cleanup` and `ecosystem/jest-canvas-mock` (Jest 30.5.2). Vitest:
   * `true`, as each isolated file evaluates an externalized package again; recorded by
   * `module/vitest-externals-two-files` (Vitest 5.0.5). Neutral: `false`
   * (speed: one evaluation per worker). A native project: `true` (`nativeModulePolicy`).
   */
  readonly reevaluateHookingExternals: boolean
  // D221.
  /**
   * Whether a shared external whose first load, while a test file runs, adds a key to the global or
   * replaces one is evaluated per file from the next file on, with what that load evaluated, as
   * the externals `reevaluateHookingExternals` learns are. The environment's restore takes such a
   * key away after the file, and a shared copy never writes it again (msw's interceptors add the
   * context they mark their own connections with). An accessor that became a data key (a lazy
   * global's first read) and a deleted key are not writes. When `false`, writes are not watched. A
   * no-op under isolation `none`.
   *
   * Jest: `true`, as jest-runtime evaluates a package again on every file's fresh global; recorded
   * by `ecosystem/load-time-global`, `ecosystem/msw-setup-file` and `ecosystem/msw-node` (Jest
   * 30.5.2). Vitest: `true`, recorded by `module/vitest-externals-two-files` (Vitest 5.0.5).
   * Neutral: `false` (speed: one evaluation per worker,
   * and no second walk of the global per watched load). A native project: `true`
   * (`nativeModulePolicy`).
   */
  readonly reevaluatePatchingExternals: boolean
  // D262.
  /**
   * Whether a module reset reaches packages in `node_modules` too. When `true`, once a test file
   * has reset its modules (`resetModules`), and inside an isolated registry (`isolateModules`,
   * `isolateModulesAsync`), every package the file loads is evaluated again in the file's own
   * registry, with its dependencies, so its module state is fresh (a command-line package that
   * registers its flags on a shared default program can be loaded again). Before the file's first
   * reset nothing changes. Builtins and native addons stay shared. When `false`, a reset empties
   * only the project's own modules and a package keeps the instance the worker loaded. A no-op
   * under isolation `none`, where one registry serves every file of the worker.
   *
   * Jest: `true`, as jest-runtime's registry holds every module and a reset empties all of it;
   * recorded by `module/reset-modules-externals` (Jest 30.5.2). Vitest: `false`, not recorded
   * yet (an externalized dependency is believed to stay loaded). Neutral: `false` (speed: a reset
   * evaluates only the project's own modules again).
   */
  readonly resetReachesExternals: boolean
  // research: track-04 L316
  /** Paths `automock` leaves real (Jest `unmockedModulePathPatterns`). Jest: `[]`. Vitest: `[]`. */
  readonly unmockedPathPatterns: readonly RegExp[]
  /**
   * What a failing frame in a transformed file is called. `mapped-name`: the name the file's source
   * map holds at the frame's own position (the identifier called there), so a failed matcher's
   * frame reads `at Object.toBe (x.test.ts:6:15)`, as Jest's source-map support does, and every
   * frame is laid out as `@jest/source-map` lays it out, without V8's `async` prefix on an awaiting
   * caller (`at outer (x.ts:7:3)`). `engine`: the name and layout V8 gave the frame
   * (`at Object.<anonymous>`, `at async outer (…)`). Jest: `mapped-name`, recorded by
   * `cli/failure-frames` and `cli/stack-async-frames`. Vitest: `engine`, not recorded yet. Neutral: `engine`.
   */
  readonly stackFrameNames: 'mapped-name' | 'engine'
  // T11.16 records the Vitest value.
  /**
   * What a stack the project reads (`new Error().stack`, a caught error's) keeps of the runner's
   * own frames. `hide`: below the first frame that is not the runner's, each of the runner's frames
   * is left out; the frames above it, and every frame of the project, of Node and of a dependency,
   * stay. `keep`: every frame stays. Jest: `hide` (recorded: `cli/stack-runner-frames`). Vitest:
   * `keep`, not recorded yet. Neutral: `keep`.
   */
  readonly stackRunnerFrames: 'hide' | 'keep'
  // T11.16 records the Vitest value.
  /**
   * The first line of a stack the project reads (`error.stack`), above its frames. `name-message`:
   * `<name>: <message>` from the error's `name` (`Error` when it is missing or empty) and its
   * `message` (empty when missing) as they are when the stack is first read, so an empty message
   * keeps its `: ` (`Error: `), an empty name reads `Error`, and Node's own coded error has no
   * `[ERR_X]` after its name, as Jest's source-map support writes it. `engine`: the header Node's
   * formatter writes (V8's `Error` for an empty message, `TypeError [ERR_X]: …` for Node's coded
   * errors). Jest: `name-message` (recorded: `cli/stack-header`). Vitest: `engine`, not recorded
   * yet. Neutral: `engine`.
   */
  readonly stackHeader: 'name-message' | 'engine'
  // T11.16 records the Vitest value.
  /**
   * What a shared external's native load sees of the patches the process's own code made to
   * Node's CommonJS loader (`Module.prototype.require`, `Module._load`, `Module._resolveFilename`;
   * Next.js's require hook, which next/jest's config and transformer install, patches two). `apply`:
   * the loader as it is, so the external's own `require`s go through them, as Node has it. `skip`:
   * the load runs with the three as Provino found them when it started, so no patch made outside
   * the test files reaches a test file's modules, as jest-runtime loads them itself and never calls
   * Node's loader (`require`s a module makes later, outside its load, are not covered). Jest:
   * `skip`, recorded by `cli/module-patch-outer-realm` (Jest 30.5.2). Vitest: `apply`, not recorded
   * (an externalized dependency loads through Node). Neutral: `apply`.
   */
  readonly nativeLoadPatches: 'apply' | 'skip'
  /**
   * What `require.resolve(name, { paths })` does with `paths` (a name that is an absolute path
   * ignores them under both). `node`: as Node's own `require.resolve`, a builtin answers first,
   * each listed directory in order is a starting point of its own (a relative one taken from the
   * working directory), a bare name walks up from it through `node_modules` only, no name mapper
   * applies, and a miss is the `module-not-found` text. `importer-relative`: a name-mapper rule
   * answers first (a rule that matches and resolves to nothing throws its miss), a relative
   * directory in `paths` is taken from the requiring file's directory, a bare name is looked up in
   * the directory itself after its `node_modules` walk, and a miss is the
   * `resolve-paths-not-found` text.
   *
   * Jest: `importer-relative` (jest-runtime `internals/cjsRequire.ts`, `resolve`), recorded by
   * `resolve/require-resolve-paths` (Jest 30.5.2). Vitest: `node`, not recorded yet (a test file's
   * `require` is Node's). Neutral: `node`.
   */
  readonly requireResolvePaths: 'node' | 'importer-relative'
  /**
   * What `require('module')` (and `node:module`, and an import of either) gives a module the
   * loader runs. `node`: Node's own object, shared by the worker. `registry`: a class of its own
   * per file registry that extends Node's `Module`, with Node's enumerable statics copied onto it
   * and `Module` pointing at itself; its `createRequire(filename)` (a file URL taken, a relative
   * path refused) returns a `require` that loads through the file's registry, so a module it loads
   * is the instance the file's own `require` gives and a mock applies through it; its
   * `syncBuiltinESMExports` does nothing, and its `register` and `registerHooks` throw the
   * `module-hooks-unsupported` text (Node's own stay when there is none).
   *
   * Jest: `registry` (jest-runtime `internals/cjsRequire.ts`, `CoreModuleProvider`), recorded by
   * `module/module-builtin-class` (Jest 30.5.2). Vitest: `node`, not recorded yet (a test file's
   * `require` is Node's). Neutral: `node` (the faster: no class per file).
   */
  readonly moduleBuiltin: 'node' | 'registry'
  /**
   * Where the calls of the builtin `vm` that default to the current context run, for a module the
   * loader evaluates (`require('vm')`, `require('node:vm')` and `import` of either):
   * `runInThisContext`, `Script#runInThisContext` and `compileFunction` without a
   * `parsingContext`. `current`: Node's `vm` as it is, so they run in the test file's own realm.
   * `outer`: in one context per worker, made on first use and holding the worker's Node globals as
   * they were before any file's environment set the global, apart from the test's (its own `global`,
   * `Array` and `process`), and kept for the worker's life, as Jest runs each test file in a
   * context of its own and its `vm` is Node's, which reaches the process's main context. Every
   * other member is Node's own; a `Script` the served `vm` makes is still a `vm.Script`. The
   * context shares the worker's `Buffer`, `ArrayBuffer` and `Uint8Array`, as a Jest test context
   * shares its main context's, and its own error classes also take the worker's errors (a failed
   * `require`); its other intrinsics stay its own. A package Node loads itself gets Node's `vm`
   * under both.
   *
   * Jest: `outer`, recorded by `module/vm-outer-context` and `module/vm-outer-context-intrinsics`
   * (Jest 30.5.2). Vitest: `current`, not
   * recorded yet (a test file's `vm` is Node's). Neutral: `current` (no context to make).
   */
  readonly vmThisContext: 'current' | 'outer'
  /**
   * The registry's error texts, by code. Empty means the neutral text. Jest's come from
   * jest-runtime's `MockState.ts` and jest-resolve; Vitest's from `@vitest/mocker`.
   */
  readonly messages: ModuleMessages
  /**
   * The text of a name-mapper rule that matched with no target resolving, or `null` for none: the
   * miss is then a `module-not-found`. Jest: jest-resolve's configuration error
   * (`createNoMappedModuleFoundError`), recorded by `resolve/mapper-miss`. Vitest: `null`.
   */
  readonly mapperMiss: Behaviour<FormatMapperMiss> | null
}
