// The per-file half of the engine (Track 2 R1 steps 3–4, F3): instances of the worker's records,
// evaluated synchronously unless something in their reach can make them wait. A registry never
// compiles or transforms; it calls the records' compiled wrappers with fresh linkers (a registry of
// one file through a fresh run of the record's script each time, `compile`'s `fresh`).
//
// Every edge (a static import, `require`, `import()`, and a late import, D38) resolves, then asks
// the running file's module-mock registry (T2.5 + T4.8): a mocked edge gets `materialize`'s value,
// shaped for the edge (`interop.ts`); any other gets the real module. With no module-mock registry,
// nothing is mocked and an edge costs what it did before B13c. The runner's own loads (a setup or
// test file, with no parent) never ask: that module itself is never mocked.
//
// An ES module loaded by `import` evaluates with the async wrapper when its graph has top-level
// await, when it reaches a module with late deps (a late dependency may itself await), or when a
// mocked edge can be pending (`awaitFactory`). Each wrapper passes its mode to its edges, so a sync
// edge never binds a Promise: it refuses with `ERR_REQUIRE_ASYNC_MODULE` instead.
import { AsyncLocalStorage } from 'node:async_hooks'
import { createRequire, isBuiltin } from 'node:module'
import { dirname, isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { inspect } from 'node:util'
import type {
  MaterializeOptions,
  ModuleId,
  ModuleMockRegistry,
  ModuleScopeValues,
  ResolveKind,
  SharedModule,
} from '@provino/types'
import { LoaderError, ModuleNotFoundError, type RequireEsmError } from '../errors.ts'
import { reevaluatesExternals } from '../reevaluation.ts'
import {
  claimedLoad,
  demoteOnParseFailure,
  isClaimedUserModule,
  isTakenByTransform,
} from './claims.ts'
import { edgeConditions, runsAsEsm } from './edge-kind.ts'
import {
  claimedReach,
  conditionalReach,
  createLedger,
  evaluatedPerFile,
  mappedReach,
  mockedReach,
  noteInlined,
  noteRuntimeLoad,
  packageClosure,
  servedReach,
} from './inline.ts'
import { actualView, cjsNamespace, createInteropCache, esmExports } from './interop.ts'
import { importerLookupPaths } from './lookup-paths.ts'
import { loaderMessage } from './messages.ts'
import { MODULE_BUILTIN_ID, registryModuleClass } from './module-builtin.ts'
import { urlOf } from './module-id.ts'
import { withNodeLoader } from './node-loader.ts'
import {
  type ContextReader,
  contextImport,
  contextRunner,
  jsonFor,
  runInThisRealm,
  type WrapperRunner,
} from './realm.ts'
import {
  type Compiled,
  compile,
  externalKey,
  type FirstLoad,
  type Found,
  type InlinedHere,
  importServedByHooks,
  linkAsync,
  linkSync,
  type ModuleRecord,
  preloadAsync,
  prepareHosted,
  type Records,
  recordFor,
  requireRefused,
  resolveFromPaths,
  resolveOrMissing,
  resolveRunnerTarget,
  resolveTarget,
  scopeOf,
  setResolved,
  type Target,
  targetOfId,
  toModuleId,
} from './records.ts'
import { learnUnwatchable, watchedLoad } from './reevaluate.ts'
import { requireEsmError } from './require-esm.ts'

/** How the edge loads: `import` (a namespace) or `require` (the value itself). */
type Style = 'esm' | 'cjs'

/** How the module making the edge evaluates: a plain wrapper can't wait, an async one can. */
type Mode = 'sync' | 'async'

/** What `#maybeInline` decided for an external: shared, or inlined for the file's mocks or not. */
type Inlined = false | 'mocks' | 'kept'

/** The served modules of a dialect that serves none. */
const NO_MODULES: readonly string[] = []

/** The builtin `process`, as both of its specifiers (`process`, `node:process`) resolve. */
const PROCESS_ID = 'node:process'

/** The builtin `vm`, as both of its specifiers (`vm`, `node:vm`) resolve. */
const VM_ID = 'node:vm'

/**
 * The running file's own `process` when `target` is the builtin and the worker handed the file one
 * (`FileContext.process`); `undefined` otherwise, and the builtin is served as any other, once per
 * worker. Asked at each edge, so a module evaluated in a file gets that file's copy; under isolation
 * `none` a module is evaluated once for the worker, so it keeps the copy of the file that evaluated
 * it, and only a later edge (a `require` in a function a later file calls) gets the later file's.
 */
function fileProcessOf(target: Found, context: FileContext): object | undefined {
  if (target.kind !== 'builtin' || target.id !== PROCESS_ID) return undefined
  return context.process?.()
}

/**
 * The served `vm` (`Records.outerVm`, `ModulePolicy.vmThisContext: 'outer'`) when `target` is the
 * builtin; `undefined` otherwise, and Node's own serves. One object per worker.
 */
function outerVmOf(target: Found, state: Records): object | undefined {
  if (target.kind !== 'builtin' || target.id !== VM_ID || state.outerVm === null) return undefined
  return state.outerVm()
}

interface Instance {
  status: 'evaluating' | 'done' | 'errored'
  /** ESM: the exports object (`interop.ts`); JSON: its namespace. `null` for CJS. */
  readonly exports: Record<string | symbol, unknown> | null
  /** CJS: the `module` object; `require()` returns its `exports`. */
  readonly module: ModuleObject | null
  promise: Promise<object> | null
  error: unknown
  /** The actual paths' view of an ES module's exports, built once. */
  view: object | null
  /**
   * The keys `export * from` added to an ES module's exports, noted only while the shared-state
   * check listens (`Registry.onEvaluated`); `null` otherwise.
   */
  reexports: Set<string> | null
}

/** What a sync edge asks of `materialize` under `syncMocks: 'settle'`: one object, no allocation per edge. */
const SETTLE_NOW: MaterializeOptions = Object.freeze({ sync: true })

/** A mocked edge's value as it is. */
const IDENTITY = (value: unknown): unknown => value

/**
 * A mock's value that isn't ready (a factory's Promise under `awaitFactory`), kept apart from a
 * module whose own value is a Promise.
 */
class Pending {
  readonly promise: Promise<unknown>
  constructor(promise: Promise<unknown>) {
    this.promise = promise
  }
}

/** What the running file brings: its module-mock registry and its per-module bindings. */
export interface FileContext {
  /** `null`: nothing is mocked. */
  readonly mocks: ModuleMockRegistry | null
  readonly scope: ModuleScopeValues | null
  /** The file's own `process` (`FileRegistryOptions.fileProcess`); `null`: the worker's serves. */
  readonly process: (() => object | undefined) | null
}

/** No file's context: nothing is mocked, and a module that names a binding sees the global. */
export const NO_FILE: FileContext = Object.freeze({ mocks: null, scope: null, process: null })

/** A specifier that names a file or a URL, not a package or a builtin. */
const FILE_SPECIFIER = /^(?:\.{1,2}\/|\/|file:)/

/** The `module` a user module sees: a CommonJS wrapper's argument, or an ES module's scope binding. */
interface ModuleObject {
  readonly id: string
  readonly filename: string
  exports: unknown
  loaded: boolean
}

/**
 * What Jest's `require.resolve` loops over for `options.paths`: nothing when it is falsy, the
 * array itself, or whatever an iterable (a string, by character) yields; `TypeError` otherwise.
 */
function importerPaths(paths: unknown): readonly unknown[] | undefined {
  if (!paths) return undefined
  if (Array.isArray(paths)) return paths
  if (
    (typeof paths === 'string' || typeof paths === 'object') &&
    typeof (paths as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function'
  ) {
    return Array.from(paths as Iterable<unknown>)
  }
  throw new TypeError('options.paths is not iterable')
}

function newModuleObject(record: ModuleRecord): ModuleObject {
  return { id: record.path, filename: record.path, exports: {}, loaded: false }
}

/** Not mocked: the edge loads the real module. */
const REAL: unique symbol = Symbol('real')

function moduleNamespace(): Record<string | symbol, unknown> {
  const namespace: Record<string | symbol, unknown> = Object.create(null)
  Object.defineProperty(namespace, Symbol.toStringTag, { value: 'Module' })
  return namespace
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof Reflect.get(value, 'then') === 'function'
  )
}

/**
 * `__vite_ssr_exportAll__`: re-export every name except `default` that isn't already set. `noted`
 * (the shared-state check's, under `none` only) gets each key it adds.
 */
function exportAll(target: object, source: unknown, noted: Set<string> | undefined): void {
  if (source === null || typeof source !== 'object') return
  for (const key in source) {
    if (key === 'default' || key in target) continue
    Object.defineProperty(target, key, {
      enumerable: true,
      configurable: true,
      get: () => Reflect.get(source, key),
    })
    noted?.add(key)
  }
}

const NO_REEXPORTS: ReadonlySet<string> = new Set()

/** What `SharedModules` says of an instance: a CommonJS module's `module.exports` as it is now. */
function sharedModuleOf(id: ModuleId, instance: Instance): SharedModule {
  return instance.module === null
    ? { id, exports: instance.exports, esm: true, reexports: instance.reexports ?? NO_REEXPORTS }
    : { id, exports: instance.module.exports, esm: false, reexports: NO_REEXPORTS }
}

/** A `require()` of something that can only be loaded asynchronously. */
/**
 * Per worker, whether each `node_modules` file a `realm` file inlines is one the dialect refuses to
 * run untransformed (`untransformedEsm`): read once, whichever file asks.
 */
const untransformedEsmByState = new WeakMap<Records, Map<string, boolean>>()

/**
 * The dialect's `require-esm` error for a `node_modules` file a `realm` registry inlines though no
 * transform takes it, when it has ES module syntax (`requireEsmError`'s conditions); `undefined`
 * for any other file. jest-runtime evaluates such a file in the test's context as written, as
 * CommonJS, and its `CjsLoader` turns the `SyntaxError` into `Must use import to load ES Module`;
 * the registry would otherwise strip and run it (`cli/transform-node-modules-ignored`).
 */
function untransformedEsm(state: Records, path: string): RequireEsmError | undefined {
  let known = untransformedEsmByState.get(state)
  if (known === undefined) {
    known = new Map()
    untransformedEsmByState.set(state, known)
  }
  const refused = known.get(path)
  if (refused === false) return undefined
  const error = requireEsmError(
    state.options,
    state.edgeKinds,
    path,
    new SyntaxError('Cannot use import statement outside a module'),
  )
  if (refused === undefined) known.set(path, error !== undefined)
  return error
}

/** An `import` of `target` that loads it as an ES module when it runs as one itself (a runner's load). */
function importerOfItself(target: Found): string | null {
  return target.kind === 'external' ? target.path : null
}

function requireError(what: string, why: string): LoaderError {
  return new LoaderError('ERR_REQUIRE_ASYNC_MODULE', `require() cannot load ${what}: ${why}`)
}

/** A load inside a module evaluating synchronously, of something that can't be. */
function syncLoadError(what: string, why: string): LoaderError {
  return new LoaderError(
    'ERR_REQUIRE_ASYNC_MODULE',
    `${what} can't be loaded synchronously: ${why}`,
  )
}

/**
 * One stack of instance maps: the top is used; `isolateModules` pushes a fresh one and removes
 * that same map when it finishes, wherever it ended up in the stack. A scratch load (automock's
 * real load) has a map of its own, carried in its own async context, so a load running beside it
 * never shares it.
 */
export class Registry {
  readonly #state: Records
  readonly #maps: Map<ModuleId, Instance>[]
  /** Namespaces built for CommonJS values and mocks, one per value, as Babel caches its wildcard. */
  readonly #cache = createInteropCache()
  /** The scratch load's own instance map, in its async context; made on the first scratch load. */
  #scratch: AsyncLocalStorage<Map<ModuleId, Instance>> | null = null
  /** How many scratch loads are running: with none, `#instances` asks no async context. */
  #scratchLoads = 0
  /**
   * How each node_modules file was served, per instance map (T2.6, B13d Gap 3): shared (`false`),
   * inlined because the file's mocks reach it (`'mocks'`, the ones `dropInlined` drops under
   * `none`), or inlined for another reason (`'kept'`: a served module, or evaluated per file, which
   * is the worker's for good). A module already served keeps its instance, so a `doMock` that comes
   * after its first load doesn't change it, `resetModules` forgets it, and an `isolateModules`
   * layer decides afresh.
   */
  readonly #memory = new WeakMap<Map<ModuleId, Instance>, Map<string, Inlined>>()
  /** What this file inlined, for the budget and `LeakReport.inlinedForMocks`. */
  #ledger = createLedger()
  /** The running file's context. Under `none` the registry is shared, and each file sets its own. */
  context: FileContext = NO_FILE
  /**
   * Hears each user module this registry finishes evaluating into its base map (B29b, the
   * worker's shared-state check): set on the `none` tier's shared registry only, and only while
   * someone listens (`sharedModulesOf`), so any other registry pays one `null` check per
   * evaluation.
   */
  onEvaluated: ((module: SharedModule) => void) | null = null
  /**
   * Opens a window around each external's first native `require` by this registry (B29b, the
   * worker's shared-state check): set on the `none` tier's shared registry only, while someone
   * watches (`SharedModules.watchExternalLoads`). The end it returns is called whatever the load
   * did. A registry that evaluates externals per file watches through `watchedLoad` instead.
   */
  onExternalLoad: ((path: string) => (() => void) | null) | null = null
  /** Whether a window of `onExternalLoad` is open: a load inside it is part of it. */
  #inExternalLoad = false
  /**
   * The user modules the running file asked for (under `none`, where the registry outlives the
   * file): a module an earlier file evaluated is found, not evaluated again, and is still one the
   * file loaded. `null` outside `beginFile`/`endFile`.
   */
  #touched: Set<ModuleId> | null = null
  /**
   * The user modules each module loaded through an edge its static deps don't name (a
   * `require(variable)`, a runtime `import()`), by importing module, noted while a file is being
   * counted (`#touched` is set). Under `none` a later file finds the importer evaluated, not
   * evaluated again, so what it loaded then is what `loadedByFile` follows for it.
   */
  readonly #dynamicLoads = new Map<ModuleId, Set<ModuleId>>()

  /**
   * Whether this registry evaluates externals again per file (`reevaluateHookingExternals` or
   * `reevaluatePatchingExternals`, D127, D132): never one that outlives its files
   * (`sharedAcrossFiles`, isolation `none`), which keeps every module it evaluated, so neither
   * watches nor inlines for it. Each file is not evaluated again under `none` by design, so
   * neither is an external.
   */
  readonly #reevaluates: boolean
  /**
   * Whether a module reset reaches the externals too (`resetReachesExternals`, D262): never in a
   * registry that outlives its files (isolation `none`), where every file shares what it holds.
   */
  readonly #resetReaches: boolean
  /**
   * Whether this file has reset its modules under `#resetReaches`: from then on every evaluable
   * external the file loads is evaluated in its registry, never served from the worker's cache.
   */
  #wasReset = false
  readonly #firstLoad: FirstLoad | undefined
  /**
   * Whether each evaluation runs a fresh wrapper function (`compile`'s `fresh`): in a registry of
   * one file, every module evaluated here is evaluated again in the next file's, and a fresh
   * wrapper keeps one file's feedback out of the next. A registry shared across files (`none`)
   * evaluates a module once, and calls the one wrapper the worker made.
   */
  readonly #freshWrappers: boolean
  /** The mock policy's keys, read once (`#mocked` runs per edge): `awaitFactory`. */
  readonly #awaitFactory: boolean
  /** `awaitFactory` with `syncMocks: 'settle'`: a sync edge asks `materialize` to settle. */
  readonly #settlesSync: boolean
  /** `factoryShape: 'namespace'` under 'settle': an `import` may see a `require`-built mock as its file. */
  readonly #importsValueFile: boolean
  /** `factoryShape: 'module-value'`: an `import` sees a mock through the CommonJS interop. */
  readonly #interopsMocks: boolean
  /** `ModulePolicy.moduleRequire` is `own`: a CommonJS module's `module.require` is its own `require`, non-enumerable. */
  readonly #ownsModuleRequire: boolean
  /** `ModulePolicy.moduleBuiltin` is `registry`: the `module` builtin is this registry's own class. */
  readonly #ownsModuleBuiltin: boolean
  /** That class, made on the first edge that asks for it. */
  #moduleClass: object | undefined
  /**
   * The `realm` tier's context reader (`FileRegistryOptions.context`), or `null` for a registry
   * that evaluates in the worker's own realm (`registry`, `none`).
   */
  readonly #realm: ContextReader | null
  /** How each wrapper script runs, chosen once: in the file's context under `realm`, else here. */
  readonly #run: WrapperRunner

  constructor(state: Records, sharedAcrossFiles = false, realm: ContextReader | null = null) {
    this.#state = state
    this.#realm = realm
    this.#run = realm === null ? runInThisRealm : contextRunner(realm)
    const policy = state.options.policy
    this.#awaitFactory = policy.awaitFactory
    this.#settlesSync = policy.awaitFactory && policy.syncMocks === 'settle'
    this.#importsValueFile = policy.factoryShape === 'namespace' && policy.syncMocks === 'settle'
    this.#interopsMocks = policy.factoryShape === 'module-value'
    this.#ownsModuleRequire = policy.moduleRequire === 'own'
    this.#ownsModuleBuiltin = policy.moduleBuiltin === 'registry'
    this.#maps = [new Map()]
    // Under `realm` every evaluable external is the file's own from its first load
    // (`#freshExternals`): there is nothing for D127's watch to learn.
    this.#reevaluates =
      reevaluatesExternals(state.options.policy) && !sharedAcrossFiles && realm === null
    this.#resetReaches = policy.resetReachesExternals && !sharedAcrossFiles
    this.#freshWrappers = !sharedAcrossFiles
    this.#firstLoad = this.#reevaluates ? (path) => this.#watchedFirstLoad(path) : undefined
  }

  get #instances(): Map<ModuleId, Instance> {
    if (this.#scratchLoads > 0) {
      const scratch = this.#scratch?.getStore()
      if (scratch !== undefined) return scratch
    }
    const top = this.#maps.at(-1)
    if (top === undefined) throw new Error('registry has no instance map')
    return top
  }

  get #interop() {
    return this.#state.options.policy.interopDefault
  }

  /** Whether a mocked edge may be a Promise to wait for (`awaitFactory`, with mocks in play). */
  get #mocksMayWait(): boolean {
    return this.#state.options.policy.awaitFactory && this.context.mocks !== null
  }

  /**
   * The user module `id` of the base map, once it has finished evaluating, with its exports as they
   * are now (`SharedModules.get`): not a `node_modules` file, not an `isolateModules` layer.
   */
  sharedModule(id: ModuleId): SharedModule | undefined {
    const instance = this.#maps[0]?.get(id)
    if (instance?.status !== 'done' || this.#state.records.get(id)?.thirdParty !== false) {
      return undefined
    }
    return sharedModuleOf(id, instance)
  }

  /**
   * Tells `onEvaluated` of `instance`, when it is a user module's in the base map. The module has
   * evaluated whatever the listener does: a throw is the listener's, and never reaches the
   * evaluation (it would mark the module errored, and fail every later load of it).
   */
  #evaluated(record: ModuleRecord, instance: Instance): void {
    const listener = this.onEvaluated
    if (listener === null || record.thirdParty || this.#maps[0]?.get(record.id) !== instance) return
    try {
      listener(sharedModuleOf(record.id, instance))
    } catch {
      // The listener's own failure: nothing the module or the file can act on.
    }
  }

  /** Where `export *` notes the keys it adds: only while the shared-state check listens. */
  #reexportsOf(instance: Instance): Set<string> | undefined {
    if (this.onEvaluated === null) return undefined
    instance.reexports ??= new Set()
    return instance.reexports
  }

  loaded(): ModuleId[] {
    return [...new Set(this.#maps.flatMap((map) => [...map.keys()]))]
  }

  /** Starts counting the modules a file asks for (the shared registry of tier `none`). */
  beginFile(): void {
    this.#touched = new Set()
  }

  /** Stops counting; the next `beginFile` starts over. */
  endFile(): void {
    this.#touched = null
  }

  /**
   * What the file loaded, under `none`: the modules it asked for and, through each one's
   * dependency edges, the loaded modules those reach (an evaluated module's imports are part of
   * what the file needs, though the file didn't evaluate them). Over-approximate for a CommonJS
   * module, whose edges are its `require` calls as the scan sees them. Without `beginFile`, every
   * instance.
   */
  loadedByFile(): ModuleId[] {
    const touched = this.#touched
    if (touched === null) return this.loaded()
    const seen = new Set<ModuleId>(touched)
    const queue = [...touched]
    const reach = (target: ModuleId): void => {
      if (seen.has(target) || !this.#maps.some((map) => map.has(target))) return
      seen.add(target)
      queue.push(target)
    }
    for (let at = 0; at < queue.length; at++) {
      const id = queue[at]
      if (id === undefined) continue
      // The targets the record linked (every static dep, and a `require`'s specifier once it has
      // resolved), not a new resolve of each specifier: the walk runs once per file over every
      // module the file reaches.
      const record = this.#state.records.get(id)
      if (record !== undefined) {
        for (const target of record.resolved.values()) {
          if (target.kind === 'user') reach(target.id)
          else if (target.kind === 'external') reach(toModuleId(target.path))
        }
      }
      const loads = this.#dynamicLoads.get(id)
      if (loads !== undefined) for (const target of loads) reach(target)
    }
    return [...seen]
  }

  /**
   * Notes that `importer` loaded the user module `id` through an edge that can be dynamic. Only
   * while a file is counted: a registry of any other tier is the file's own and never asks.
   */
  #noteLoad(importer: string, id: ModuleId): void {
    if (this.#touched === null) return
    const key = toModuleId(importer)
    let loads = this.#dynamicLoads.get(key)
    if (loads === undefined) {
      loads = new Set()
      this.#dynamicLoads.set(key, loads)
    }
    loads.add(id)
  }

  /**
   * Empties every layer of the stack and keeps its depth, so an `isolateModules` call that is
   * still running removes its own (now empty) map when it finishes.
   */
  reset(): void {
    if (this.#resetReaches) this.#wasReset = true
    for (const map of this.#maps) {
      map.clear()
      this.#memory.delete(map)
    }
  }

  /** The modules this file inlined for its mocks, in the order they were. */
  inlined(): ModuleId[] {
    return [...this.#ledger.modules]
  }

  /**
   * Ends the file's inlining for its mocks under `none`: the registry is shared and outlives the
   * file, so the instances inlined for its mocks go and the next file sees the shared module, and
   * every verdict but a positive one for a served module is forgotten (the next file's mocks
   * decide afresh). An external inlined for a served module keeps its instance: under `none` no
   * module is evaluated again. Any other tier's registry is the file's own and is reset instead.
   */
  dropInlined(): void {
    for (const map of this.#maps) {
      const memory = this.#memory.get(map)
      if (memory === undefined) continue
      for (const [path, inlined] of memory) {
        if (inlined === 'mocks') map.delete(toModuleId(path))
        if (inlined !== 'kept') memory.delete(path)
      }
    }
    this.#ledger = createLedger()
  }

  /**
   * Drops the live instance of the user module `specifier` resolves to from `importer`, so its
   * next import or require evaluates it again. The specifier is resolved as an `import` and as a
   * `require`, since a package's `exports` can map them to different files and either may be the
   * one that was loaded. Records stay (compiled code is shared), and so does every other
   * instance: the module's dependencies keep theirs. An external, a builtin, a module that was
   * never loaded or a specifier that doesn't resolve (for that kind) is a no-op; the import
   * itself reports the last one.
   */
  invalidate(specifier: string, importer: string): void {
    for (const kind of ['import', 'require'] as const) {
      const target = resolveOrMissing(this.#state, specifier, importer, kind)
      if (target.kind === 'user') this.#instances.delete(target.id)
    }
  }

  isolate<R>(fn: () => R): R {
    const map = this.#push()
    try {
      return fn()
    } finally {
      this.#remove(map)
    }
  }

  async isolateAsync<R>(fn: () => Promise<R>): Promise<R> {
    const map = this.#push()
    try {
      return await fn()
    } finally {
      this.#remove(map)
    }
  }

  #push(): Map<ModuleId, Instance> {
    const map = new Map<ModuleId, Instance>()
    this.#maps.push(map)
    return map
  }

  /** Removes `map` itself, not whatever is on top: isolated calls can overlap and finish in any order. */
  #remove(map: Map<ModuleId, Instance>): void {
    const index = this.#maps.lastIndexOf(map)
    if (index > 0) this.#maps.splice(index, 1)
  }

  /**
   * Runs `load` with a fresh instance map of its own, in its async context: everything it loads,
   * synchronously or after an await, lands there and is dropped with it, and a load started
   * outside it never sees it.
   */
  #inScratch<R>(load: () => R): R {
    this.#scratch ??= new AsyncLocalStorage()
    this.#scratchLoads++
    let result: R
    try {
      result = this.#scratch.run(new Map(), load)
    } catch (error) {
      this.#scratchLoads--
      throw error
    }
    if (result instanceof Promise) {
      return result.finally(() => {
        this.#scratchLoads--
      }) as R
    }
    this.#scratchLoads--
    return result
  }

  // ---- the runner's own loads: never mocked themselves ----

  /**
   * The runner's `import(specifier)` of a setup or test file: link asynchronously, then evaluate.
   * `evaluated` is called as the file's own evaluation ends (`ImportFile`): at once for a module
   * that evaluates synchronously, when its promise settles for one that waits.
   */
  async load(
    specifier: string,
    importer: string,
    isTest: boolean,
    evaluated?: () => void,
  ): Promise<object> {
    const host = this.#state.host
    if (host !== null) await prepareHosted(this.#state, host, specifier, importer, true)
    const resolved = resolveRunnerTarget(this.#state, specifier, importer, 'import')
    // Loaded as an ES module when it runs as one itself, as jest-runtime loads a setup or test file.
    const target = this.#maybeInline(resolved, true, importerOfItself(resolved))
    if (target.kind !== 'user') return this.#externalAsync(target)
    // An entry the file asked for: no edge of another module leads to it.
    this.#touched?.add(target.id)
    const record = recordFor(this.#state, target.id, isTest)
    await this.#link(record)
    const value = this.#evaluateForImport(record)
    if (evaluated === undefined) return value
    if (!(value instanceof Promise)) {
      evaluated()
      return value
    }
    return value.then((settled) => {
      evaluated()
      return settled
    })
  }

  /** The runner's `require(specifier)`: link and evaluate synchronously. */
  loadSync(specifier: string, importer: string, isTest: boolean): unknown {
    const target = this.#maybeInline(
      resolveRunnerTarget(this.#state, specifier, importer, 'require'),
      true,
    )
    if (target.kind !== 'user') return this.#requireExternal(target)
    this.#touched?.add(target.id)
    const record = recordFor(this.#state, target.id, isTest)
    if (this.#state.host?.hosted.has(record.id) === true) throw requireRefused(record.id, 'hosted')
    linkSync(this.#state, record)
    return this.#requireRecord(record)
  }

  // ---- edges from a module ----

  /** An `import()` from `importer`, through the mock decision. */
  async importFrom(specifier: string, importer: string): Promise<object> {
    const host = this.#state.host
    if (host !== null) await prepareHosted(this.#state, host, specifier, importer)
    const target = resolveOrMissing(this.#state, specifier, importer, 'import')
    let mocked: unknown
    try {
      mocked = this.#mockOf(target, specifier, importer, 'esm')
    } catch (error) {
      if (target.kind === 'missing') return importServedByHooks(specifier, error)
      throw error
    }
    if (mocked !== REAL) return (await this.#settleFor(mocked, specifier, 'async')) as object
    this.#noteRuntimeLoad(importer, target)
    const found = this.#maybeInline(target as Found, false, importer)
    if (found.kind !== 'user') return this.#externalAsync(found)
    this.#noteLoad(importer, found.id)
    const record = recordFor(this.#state, found.id, false)
    await this.#link(record)
    return this.#evaluateForImport(record)
  }

  /**
   * A `require` from `importer` (from `record`, whose linked targets it reuses), through the mock
   * decision. `exact`: resolved as written, a `require`, whatever the importer runs as (a
   * `createRequire` of a file, as jest-runtime resolves one as CommonJS).
   */
  requireFrom(specifier: string, importer: string, record?: ModuleRecord, exact = false): unknown {
    const target =
      record === undefined
        ? resolveOrMissing(this.#state, specifier, importer, 'require', exact)
        : this.#targetOf(record, specifier, 'require')
    const mocked = this.#mockOf(target, specifier, importer, 'cjs', true)
    if (mocked !== REAL) {
      if (mocked instanceof Pending) {
        throw requireError(`'${specifier}'`, 'its mock is asynchronous')
      }
      return mocked
    }
    this.#noteRuntimeLoad(importer, target)
    const found = this.#maybeInline(target as Found)
    if (found.kind !== 'user') return this.#requireExternal(found)
    // A target the record linked is an edge the closure walk follows already.
    if (record?.resolved.get(specifier) !== target) this.#noteLoad(importer, found.id)
    const dep = recordFor(this.#state, found.id, false)
    if (this.#state.host?.hosted.has(dep.id) === true) throw requireRefused(dep.id, 'hosted')
    linkSync(this.#state, dep)
    return this.#requireRecord(dep)
  }

  /** A static import inside `record`'s wrapper, evaluating in `mode`: its target was linked ahead. */
  #importEdge(record: ModuleRecord, specifier: string, mode: Mode): unknown {
    const target = this.#targetOf(record, specifier, 'import')
    const mocked = this.#mockOf(target, specifier, record.path, 'esm', mode === 'sync')
    if (mocked !== REAL) return this.#settleFor(mocked, specifier, mode)
    const found = this.#maybeInline(target as Found, false, record.path)
    if (found.kind !== 'user') return this.#externalImport(found)
    // Linked ahead, unless an edge inlined it just now.
    const dep = this.#state.records.get(found.id) ?? this.#linkNow(found.id)
    return this.#importRecord(dep, mode)
  }

  /** A late import (D38) on the sync path: what `require()` of a rewritten ES module needs. */
  #lateImportSync(record: ModuleRecord, specifier: string): unknown {
    const target = resolveOrMissing(this.#state, specifier, record.path, 'import')
    const mocked = this.#mockOf(target, specifier, record.path, 'esm', true)
    if (mocked !== REAL) return this.#settleFor(mocked, specifier, 'sync')
    const found = this.#maybeInline(target as Found, false, record.path)
    if (found.kind !== 'user') return this.#externalImport(found)
    this.#noteLoad(record.path, found.id)
    const dep = recordFor(this.#state, found.id, false)
    linkSync(this.#state, dep)
    return this.#importRecord(dep, 'sync')
  }

  /** A mocked value for a wrapper in `mode`: an async one awaits a pending mock, a sync one can't. */
  #settleFor(mocked: unknown, specifier: string, mode: Mode): unknown {
    if (!(mocked instanceof Pending)) return mocked
    if (mode === 'async') return mocked.promise
    throw syncLoadError(`'${specifier}'`, 'its mock is asynchronous')
  }

  /**
   * The mock decision for an edge: the mocked value shaped for the edge, or `REAL`. A specifier
   * that didn't resolve is mocked only if `decideUnresolved` says so, and a module that didn't
   * transform only if `decide` does; otherwise its error is thrown here, when the edge runs.
   * `sync`: the edge runs synchronously, so a mock that can settle at once does (`syncMocks`).
   */
  #mockOf(
    target: Target,
    specifier: string,
    importer: string,
    style: Style,
    sync = false,
  ): unknown {
    const mocks = this.context.mocks
    if (target.kind === 'missing' || target.kind === 'served') {
      const served = target.kind === 'served' ? this.#served(specifier, importer, style) : REAL
      if (served !== REAL) return served
      const found = mocks?.decideUnresolved(specifier, importer, this.#importerFormat(importer))
      if (mocks !== null && found?.mocked === true) {
        return this.#mocked(mocks, found.id, style, sync)
      }
      throw new ModuleNotFoundError(target.error.code, target.error.message)
    }
    if (mocks === null) {
      if (target.kind === 'failed') throw target.error
      return REAL
    }
    const id = target.kind === 'user' || target.kind === 'failed' ? target.id : externalKey(target)
    const decision = mocks.decide(
      id,
      importer,
      target.kind === 'builtin' ? 'builtin' : style,
      specifier,
      this.#importerFormat(importer),
    )
    if (decision.mocked) return this.#mocked(mocks, decision.id, style, sync)
    if (target.kind === 'failed') throw target.error
    return REAL
  }

  /** How `importer` runs (`ModulePolicy.rootMocksImporters` reads it): an ES module or CommonJS. */
  #importerFormat(importer: string): 'esm' | 'cjs' {
    return runsAsEsm(this.#state.edgeKinds, importer) ? 'esm' : 'cjs'
  }

  /**
   * The value of a module the dialect serves (`ModuleScope.modules`) for `importer`, or `REAL`.
   * Only a `served` target gets here: no name-mapper rule took it over.
   */
  #served(specifier: string, importer: string, style: Style): unknown {
    const scope = this.context.scope
    const values = scope?.(importer as ModuleId)
    if (values === undefined || !Object.hasOwn(values, specifier)) return REAL
    const value = values[specifier]
    const policy = this.#state.options.policy
    return style === 'esm' && policy.factoryShape === 'module-value'
      ? cjsNamespace(value, policy.interopDefault, this.#cache)
      : value
  }

  /**
   * A mocked module's value for an edge. Under `factoryShape: 'module-value'` an `import` sees it
   * through the CommonJS interop, as it would the real `module.exports`; under `awaitFactory` a
   * Promise is a result to wait for, otherwise it is the module itself. On a sync edge under
   * `syncMocks: 'settle'` the registry builds what it can without a Promise (`MaterializeOptions`).
   */
  #mocked(mocks: ModuleMockRegistry, id: string, style: Style, sync: boolean): unknown {
    const served =
      sync && this.#settlesSync ? mocks.materialize(id, SETTLE_NOW) : mocks.materialize(id)
    // Under 'settle' a mock built from `require`'s view of a file is seen by an `import` as an
    // `import` of that file would see it, whichever edge built it (`moduleValueFile`).
    const valueFile =
      style === 'esm' && this.#importsValueFile ? (mocks.moduleValueFile?.(id) ?? null) : null
    const interop = this.#interop
    const shape =
      valueFile !== null
        ? (value: unknown): unknown => this.importViewOf(valueFile, value)
        : style === 'esm' && this.#interopsMocks
          ? (value: unknown): unknown => cjsNamespace(value, interop, this.#cache)
          : IDENTITY
    if (this.#awaitFactory && isThenable(served)) {
      return new Pending(Promise.resolve(served).then(shape))
    }
    return shape(served)
  }

  // ---- inlining (T2.6) ----

  /**
   * An external as the edge should load it: the same external, or a user module (inlined) for one
   * of seven reasons. The file has reset its modules, or runs inside an isolated layer, under
   * `resetReachesExternals` (D262: every evaluable external is then the file's own, as Jest's
   * registry holds node_modules packages too). It is in the per-file set (`reevaluateHookingExternals`, `evaluatedPerFile`:
   * its first load in this worker read a per-file global, D127, or the transforms make it a user
   * module, D130; it imports such a file through any chain, so it shares the file's copy and never
   * Node's cached one; or it is a dependency of the set that only files evaluated per file import,
   * D132, such as a registry a per-file plugin writes into); its closure reaches a module the
   * dialect serves (`@jest/globals`, which only the registry can serve); its closure reaches a
   * `node_modules` file the transforms make a user module (B23e, `claimedReach`); its closure has an
   * edge Node would resolve to another file than the loader does (the environment's conditions,
   * `conditionalReach`), so a native load would get another build; its closure has an edge a
   * name-mapping rule sends to another file than Node would load (`mappersReachShared`,
   * `mappedReach`), so a native load would miss the mapping, or it is the package such a rule sends
   * an edge to (`noteMappedTarget`: the packages that require it are evaluated per file, so it is
   * too); or `mocksReachShared` is on and
   * the file's mocks take an edge in its graph closure. The answer is
   * kept for the instance map in play, and later edges follow it. The runner's own loads (`runner`)
   * never ask the mocks, as the module itself is never mocked.
   *
   * A claimed file Node loads (`native`) is also loaded here, the first time, so that a native load
   * Node can't parse turns it into a user module before the edge takes its route
   * (`demoteOnParseFailure`); a file that became one since it was resolved goes that way too.
   *
   * `importer`: the module an `import` edge is in (`null` for a `require`), which decides whether a
   * `realm` file's untransformed ES module package is refused (`#refuseUntransformedEsm`). Asked
   * here, after the edge's mock decision, so a mocked package is never refused.
   */
  #maybeInline(target: Found, runner = false, importer: string | null = null): Found {
    if (target.kind !== 'external') return target
    const path = target.path
    if (this.#inlines(path, runner)) {
      // A `realm` file's inlined package that no transform takes runs as written, as in Jest.
      if (this.#realm !== null) this.#refuseUntransformedEsm(path, importer)
      return { kind: 'user', id: toModuleId(path) }
    }
    if (this.#loadClaimedNatively(target)) return { kind: 'user', id: toModuleId(path) }
    return target
  }

  /**
   * Throws the `require-esm` error for an untransformed ES module a `realm` file inlines, unless an
   * `import` edge (`importer` not `null`) from a module that runs as an ES module takes it: Jest's
   * ESM loader runs such a package (`--experimental-vm-modules`); its `require` (a CommonJS-run
   * module's `import` too, which its transform made one) is what fails.
   */
  #refuseUntransformedEsm(path: string, importer: string | null): void {
    const claims = this.#state.claims
    if (claims !== null && isTakenByTransform(claims, path)) return
    if (importer !== null && runsAsEsm(this.#state.edgeKinds, importer)) return
    const error = untransformedEsm(this.#state, path)
    if (error !== undefined) throw error
  }

  /**
   * Whether a claimed external is a user module for this edge: it became one after its native load
   * failed to parse, or its first native load, made now, fails to parse. Nothing without claims.
   */
  #loadClaimedNatively(target: Extract<Found, { readonly kind: 'external' }>): boolean {
    const claims = this.#state.claims
    if (claims === null) return false
    const load = claimedLoad(claims, target.path)
    if (load !== 'untried') return load === 'user'
    try {
      this.#requireExternal(target)
    } catch (error) {
      if (demoteOnParseFailure(claims, target.path, error)) return true
      throw error
    }
    return false
  }

  /**
   * A load by `importer` that may be one the static scan could not follow: a per-file module's
   * computed `require` of a file of its own package makes that file per file too (`noteRuntimeLoad`).
   * In the file now, unless the file has already answered for it (it then keeps that copy). Any
   * other load pays one `Set` lookup: an importer the scan reads whole is not in `dynamic`.
   */
  #noteRuntimeLoad(importer: string, target: Target): void {
    if (!this.#reevaluates || target.kind !== 'external') return
    const state = this.#state
    const perFile = state.reevaluate.perFile
    if (!perFile.dynamic.has(importer) || !perFile.members.has(importer)) return
    noteRuntimeLoad(
      state.inline,
      state.options,
      state.reevaluate,
      state.perFileSources,
      importer,
      target.path,
      this.#memory.get(this.#instances)?.has(target.path) !== true,
    )
  }

  /** Whether the external at `path` is inlined for the instance map in play (`#maybeInline`). */
  #inlines(path: string, runner: boolean): boolean {
    const inlined = this.#decideInline(path, runner)
    // From the file's first answer on, what joins the per-file set waits for the next file (D132).
    if (this.#reevaluates) this.#state.reevaluate.perFile.answered = true
    return inlined
  }

  #decideInline(path: string, runner: boolean): boolean {
    const state = this.#state
    const policy = state.options.policy
    const claims = state.claims
    // Externals evaluated per file (D127, D132): a seed, what reaches a member, what only they
    // import.
    const seeded =
      this.#reevaluates &&
      (state.reevaluate.active.size > 0 ||
        (claims !== null && claims.users.length > 0) ||
        state.inline.mappedSeeds.length > 0)
    const served = state.options.moduleScope?.modules ?? NO_MODULES
    const mocks = runner || !policy.mocksReachShared ? null : this.context.mocks
    const diverging = state.diverging
    const fresh = this.#freshExternals()
    if (
      !fresh &&
      !seeded &&
      served.length === 0 &&
      claims === null &&
      mocks === null &&
      diverging === null &&
      !state.mapped
    ) {
      return false
    }
    const map = this.#instances
    let memory = this.#memory.get(map)
    if (memory === undefined) {
      memory = new Map()
      this.#memory.set(map, memory)
    }
    let inlined = memory.get(path)
    if (inlined === undefined) {
      inlined = false
      if (!path.endsWith('.node')) {
        const userEdges = state.userEdges
        if (
          (fresh && state.evaluable(path)) ||
          (seeded &&
            evaluatedPerFile(
              state.inline,
              state.options,
              path,
              state.reevaluate,
              state.perFileSources,
            )) ||
          (served.length > 0 &&
            servedReach(state.inline, state.options, path, served, userEdges)) ||
          (claims !== null &&
            claimedReach(
              state.inline,
              state.options,
              path,
              (file) => isClaimedUserModule(claims, file),
              userEdges,
            )) ||
          (diverging !== null &&
            conditionalReach(state.inline, state.options, path, diverging, userEdges)) ||
          (state.mapped &&
            (state.inline.mappedTargets.has(path) ||
              mappedReach(state.inline, state.options, path, userEdges)))
        ) {
          inlined = 'kept'
        } else if (mocks?.active()) {
          const mockedId = mockedReach(state.inline, state.options, path, mocks, userEdges)
          if (mockedId !== null) {
            inlined = 'mocks'
            noteInlined(state.inline, state.options, this.#ledger, toModuleId(path), mockedId)
          }
        }
      }
      memory.set(path, inlined)
    }
    return inlined !== false
  }

  /** The record of a module an edge inlined, linked now: nothing linked it ahead. */
  #linkNow(id: ModuleId): ModuleRecord {
    const record = recordFor(this.#state, id, false)
    linkSync(this.#state, record)
    return record
  }

  // ---- externals ----

  /**
   * A builtin this file has a value of its own for: its `process` (`fileProcessOf`), the worker's outer
   * `vm` (`outerVmOf`, never under `realm`), or under `moduleBuiltin: 'registry'` the registry's `module` class; `undefined` for any other target.
   */
  #ownBuiltin(target: Found): object | undefined {
    const fileProcess = fileProcessOf(target, this.context)
    if (fileProcess !== undefined) return fileProcess
    // Under `realm` the file's `vm` is Node's own, whatever `vmThisContext` says: its this-context
    // is the worker's main one, which is a realm apart from the file's.
    const outerVm = this.#realm === null ? outerVmOf(target, this.#state) : undefined
    if (outerVm !== undefined) return outerVm
    if (!this.#ownsModuleBuiltin || target.kind !== 'builtin' || target.id !== MODULE_BUILTIN_ID) {
      return undefined
    }
    this.#moduleClass ??= registryModuleClass(
      (filename) => this.#requireAt(filename, undefined),
      (name) => loaderMessage(this.#state.options.policy, 'module-hooks-unsupported', { name }),
    )
    return this.#moduleClass
  }

  /**
   * An external's natively required value, shared by the worker (`require`, or the builtin), but for
   * a builtin the file has its own value of (`#ownBuiltin`).
   */
  #requireExternal(target: Found): unknown {
    const own = this.#ownBuiltin(target)
    if (own !== undefined) return own
    const key = externalKey(target)
    const state = this.#state
    if (state.required.has(key)) return state.required.get(key)
    if (target.kind !== 'external') {
      const value: unknown = createRequire(state.options.root)(key)
      state.required.set(key, value)
      return value
    }
    // One that throws on an ES module the transforms leave out is the dialect's `require-esm` error.
    return this.#loadNative(
      target.path,
      (error) => requireEsmError(state.options, state.edgeKinds, target.path, error) ?? error,
    )
  }

  /**
   * The external's first native load in this worker: a window the worker may watch (D127), whose
   * result `required` keeps. `fail` makes the error a load throws the one the caller wants.
   */
  #loadNative(path: string, fail: (error: unknown) => unknown): unknown {
    const state = this.#state
    const native = (): unknown => createRequire(path)(path)
    const skipsPatches = state.options.policy.nativeLoadPatches === 'skip'
    const load = (): unknown => {
      try {
        // Under `skip` the external's own requires meet none of the process's patches of Node's
        // loader (Jest's runtime never calls Node's), as Provino found the loader.
        return skipsPatches ? withNodeLoader(native) : native()
      } catch (error) {
        throw fail(error)
      }
    }
    const value: unknown = this.#reevaluates
      ? watchedLoad(state.reevaluate, path, load, state.evaluable, (file) =>
          packageClosure(state.inline, state.options, file),
        )
      : this.onExternalLoad === null || this.#inExternalLoad
        ? load()
        : this.#heardLoad(this.onExternalLoad, path, load)
    state.required.set(path, value)
    return value
  }

  /** `load` inside one window of `onExternalLoad`, which is closed whatever the load does. */
  #heardLoad(
    open: (path: string) => (() => void) | null,
    path: string,
    load: () => unknown,
  ): unknown {
    const end = open(path)
    this.#inExternalLoad = true
    try {
      return load()
    } finally {
      this.#inExternalLoad = false
      end?.()
    }
  }

  /**
   * The preload's first load of an external (`FirstLoad`): not one already loaded or not
   * evaluable here. Node's own error codes are kept: a graph `require` cannot evaluate (top-level
   * await, or `require(esm)` off) is `import()`'s, unwatched, and any other error is the load's,
   * since `import()` would evaluate a CommonJS module that threw a second time. A graph with
   * top-level await can't be watched, so it is learned unseen (`learnUnwatchable`).
   */
  #watchedFirstLoad(path: string): void {
    const state = this.#state
    if (state.required.has(path) || !state.evaluable(path)) return
    try {
      this.#loadNative(path, (error) => error)
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code
      if (code === 'ERR_REQUIRE_ASYNC_MODULE') {
        learnUnwatchable(state.reevaluate, path, state.evaluable, (file) =>
          packageClosure(state.inline, state.options, file),
        )
        return
      }
      if (code !== 'ERR_REQUIRE_ESM') throw error
    }
  }

  #link(record: ModuleRecord): Promise<void> {
    return linkAsync(this.#state, record, this.#firstLoad, this.#inlinedHere())
  }

  /** Whether an external is the file's own now: after a reset, and inside an isolated layer (D262). */
  #freshExternals(): boolean {
    // Under `realm` from the first load: a package shared by the worker would read the worker's
    // `globalThis` and hand the file worker-realm values (jest-runtime evaluates every
    // `node_modules` package in the test file's context too).
    if (this.#realm !== null) return true
    return this.#resetReaches && (this.#wasReset || this.#maps.length > 1)
  }

  /**
   * The externals `#decideInline` inlines for a reset (`#freshExternals`), for the preload, which
   * must not load them natively first; `undefined` when there are none.
   */
  #inlinedHere(): InlinedHere | undefined {
    if (!this.#freshExternals()) return undefined
    // Under `realm` too: an untransformed ES module is refused as its edge is taken, after the
    // edge's mock decision (`#maybeInline`), never as it is linked.
    return this.#state.evaluable
  }

  /**
   * What an `import` of an external sees, synchronously: Node's namespace when preloaded, else the
   * interop over `require`. The builtin `process` of a file with its own copy is that copy's
   * namespace (`default` and each own key, as Node's has the worker's), one per copy.
   */
  #externalImport(target: Found): object {
    const own = this.#ownBuiltin(target)
    if (own !== undefined) return cjsNamespace(own, this.#interop, this.#cache)
    if (this.#interop === 'node') {
      const native = this.#state.externals.get(externalKey(target))
      if (native !== undefined) return native
    }
    return cjsNamespace(this.#requireExternal(target), this.#interop, this.#cache)
  }

  async #externalAsync(target: Found): Promise<object> {
    await preloadAsync(this.#state, target, this.#firstLoad, this.#inlinedHere())
    return this.#externalImport(target)
  }

  // ---- the actual paths ----

  /**
   * The real module behind `id` (a resolved path, a `node:` builtin), synchronously: `require`'s
   * view of it. A scratch load runs in an instance map of its own, dropped afterwards.
   */
  actualSync(id: string, scratch = false): unknown {
    return scratch ? this.#inScratch(() => this.#actualSync(id)) : this.#actualSync(id)
  }

  /**
   * The same through `import`: a CommonJS module as its namespace. `moduleValue`
   * (`LoadActualOptions.moduleValue`) gives `require`'s view (`actualSync`'s) through this async
   * path instead, which waits for a graph that awaits.
   */
  actualAsync(id: string, scratch = false, moduleValue = false): Promise<unknown> {
    return scratch
      ? this.#inScratch(() => this.#actualAsync(id, moduleValue))
      : this.#actualAsync(id, moduleValue)
  }

  /**
   * What an `import` of `file` sees when `require` of it gives `value` (a mock built from that
   * view, `ModuleMockRegistry.moduleValueFile`): an ES module's view as it is, a JSON file's
   * value as its `default`, a CommonJS value or an external's through the interop, as
   * `actualAsync` gives each.
   */
  importViewOf(file: string, value: unknown): unknown {
    const target = this.#maybeInline(this.#actualTarget(file))
    if (target.kind !== 'user') return cjsNamespace(value, this.#interop, this.#cache)
    const format = recordFor(this.#state, target.id, false).format
    if (format === 'esm') return value
    if (format === 'json') {
      const namespace = moduleNamespace()
      namespace.default = value
      return namespace
    }
    return cjsNamespace(value, this.#interop, this.#cache)
  }

  #actualTarget(id: string): Found {
    if (id.startsWith('virtual:')) {
      throw new LoaderError('LOADER_NO_REAL_MODULE', `there is no real module behind ${id}`)
    }
    return targetOfId(this.#state, id)
  }

  #actualSync(id: string): unknown {
    const target = this.#maybeInline(this.#actualTarget(id))
    if (target.kind !== 'user') return this.#requireExternal(target)
    this.#touched?.add(target.id)
    const record = recordFor(this.#state, target.id, false)
    linkSync(this.#state, record)
    if (record.format === 'esm' && record.asyncGraph) {
      throw syncLoadError(record.path, 'its graph has top-level await')
    }
    const instance = this.#evaluateSync(record)
    if (record.format === 'cjs') return instance.module?.exports
    if (record.format === 'json') return Reflect.get(instance.exports ?? {}, 'default')
    return this.#viewOf(instance)
  }

  /** `moduleValue`: `require`'s view of a module that isn't ESM, not its namespace. */
  async #actualAsync(id: string, moduleValue = false): Promise<unknown> {
    const actual = this.#actualTarget(id)
    const target = this.#maybeInline(actual, false, importerOfItself(actual))
    if (target.kind !== 'user') {
      const required = this.#requireExternal(target)
      return moduleValue ? required : cjsNamespace(required, this.#interop, this.#cache)
    }
    this.#touched?.add(target.id)
    const record = recordFor(this.#state, target.id, false)
    await this.#link(record)
    // The instance this load evaluates, taken before its await: afterwards `#instances` may name
    // another context's map.
    const evaluated = this.#evaluateForImport(record)
    const instance = this.#instances.get(record.id)
    if (instance === undefined) throw new Error(`${record.id} was evaluated in no instance map`)
    await evaluated
    if (record.format === 'esm') return this.#viewOf(instance)
    if (!moduleValue) return this.#importValueOfInstance(instance)
    return record.format === 'json'
      ? Reflect.get(instance.exports ?? {}, 'default')
      : instance.module?.exports
  }

  #viewOf(instance: Instance): object {
    instance.view ??= actualView(instance.exports ?? {}, this.#interop)
    return instance.view
  }

  // ---- evaluation ----

  /**
   * Whether `record`, loaded through an async path, evaluates with the async wrapper: its graph
   * awaits, reaches a late import (which may await), or may meet a pending mock.
   */
  #waitsWhenImported(record: ModuleRecord): boolean {
    return record.format === 'esm' && (record.asyncGraph || record.lateGraph || this.#mocksMayWait)
  }

  /** What `import` of `record` resolves to. */
  #evaluateForImport(record: ModuleRecord): object | Promise<object> {
    if (this.#waitsWhenImported(record)) return this.#evaluateAsync(record)
    return this.#importValueOfInstance(this.#evaluateSync(record))
  }

  #requireRecord(record: ModuleRecord): unknown {
    if (record.format === 'esm' && record.asyncGraph) {
      throw requireError(record.path, 'its graph has top-level await')
    }
    const instance = this.#evaluateSync(record)
    if (instance.module !== null) return instance.module.exports
    return record.format === 'json'
      ? Reflect.get(instance.exports ?? {}, 'default')
      : instance.exports
  }

  /**
   * What a static import of `dep` sees from a wrapper in `mode`: a namespace, or inside an async
   * wrapper a Promise of one. A module already evaluating (a cycle) gives its partial namespace.
   */
  #importRecord(dep: ModuleRecord, mode: Mode): unknown {
    const instance = this.#instances.get(dep.id)
    const settled = instance?.status === 'evaluating' || instance?.status === 'done'
    if (!settled && mode === 'async' && this.#waitsWhenImported(dep)) {
      return this.#evaluateAsync(dep)
    }
    if (!settled && dep.format === 'esm' && dep.asyncGraph) {
      throw syncLoadError(dep.path, 'its graph has top-level await')
    }
    return this.#importValueOfInstance(this.#evaluateSync(dep))
  }

  /**
   * The namespace an `import` of an evaluated (or evaluating) instance sees. A CommonJS module's is
   * built from `module.exports` as it stands, and kept once the module has finished.
   */
  #importValueOfInstance(instance: Instance): object {
    if (instance.module === null) return instance.exports ?? {}
    return cjsNamespace(
      instance.module.exports,
      this.#interop,
      instance.status === 'done' ? this.#cache : undefined,
    )
  }

  #newInstance(record: ModuleRecord): Instance {
    const instance: Instance = {
      status: 'evaluating',
      exports:
        record.format === 'cjs'
          ? null
          : record.format === 'json'
            ? moduleNamespace()
            : esmExports(this.#interop),
      module: record.format === 'cjs' ? newModuleObject(record) : null,
      promise: null,
      error: undefined,
      view: null,
      reexports: null,
    }
    this.#instances.set(record.id, instance)
    // An instance found rather than made was reached by an edge or an entry that counts itself.
    this.#touched?.add(record.id)
    return instance
  }

  #evaluateSync(record: ModuleRecord): Instance {
    const instances = this.#instances
    const existing = instances.get(record.id)
    if (existing !== undefined) {
      if (existing.status === 'errored') throw existing.error
      return existing
    }
    const instance = this.#newInstance(record)
    try {
      if (record.format === 'json') {
        Object.defineProperty(instance.exports, 'default', {
          enumerable: true,
          value: jsonFor(this.#realm).parse(record.source),
        })
      } else if (record.format === 'cjs') {
        const module = instance.module
        if (module === null) throw new Error('a CJS instance has no module object')
        const require = this.#requireFor(record)
        if (this.#ownsModuleRequire) {
          Object.defineProperty(module, 'require', { value: require })
        }
        this.#wrapper(record, 'sync').call(
          module.exports,
          module.exports,
          require,
          module,
          record.path,
          dirname(record.path),
          record.dynamicImport ? this.#importFor(record) : undefined,
        )
      } else {
        const exports = instance.exports ?? {}
        this.#wrapper(record, 'sync')(
          exports,
          this.#importMeta(record),
          (specifier: string) => this.#importEdge(record, specifier, 'sync'),
          this.#importFor(record),
          (source: unknown) => exportAll(exports, source, this.#reexportsOf(instance)),
          (specifier: string) => this.#lateImportSync(record, specifier),
        )
      }
      instance.status = 'done'
      if (this.onEvaluated !== null) this.#evaluated(record, instance)
      return instance
    } catch (error) {
      instance.status = 'errored'
      instance.error = error
      // Node and Jest forget a CommonJS module whose evaluation threw, so the next `require` runs
      // it again (after a `doMock`, say). An ES module keeps its error, as Node's does.
      if (record.format === 'cjs' && instances.get(record.id) === instance) {
        instances.delete(record.id)
      }
      throw error
    }
  }

  /**
   * `import()` as `record`'s code makes it: the registry's `importFrom`, from the record's own path.
   * The rewrite hands over the value as written, so this does the ToString an `import()` does
   * first: a `URL` (`import(pathToFileURL(…))`) or any object reads as its string, and a value
   * that has none (a Symbol) rejects the returned promise, never throws.
   */
  #importFor(record: ModuleRecord): (specifier: unknown) => Promise<object> {
    const realm = this.#realm
    if (realm !== null) {
      // The promise and a ToString's `TypeError` are the file's context's own (`contextImport`).
      const load = (specifier: string): Promise<object> => this.importFrom(specifier, record.path)
      return (specifier) => contextImport(realm)(specifier, load)
    }
    return async (specifier) => this.importFrom(`${specifier}`, record.path)
  }

  #evaluateAsync(record: ModuleRecord): Promise<object> {
    const existing = this.#instances.get(record.id)
    if (existing !== undefined) {
      if (existing.status === 'errored') return Promise.reject(existing.error)
      // A cycle back into a module still evaluating sees its partial namespace.
      return existing.promise ?? Promise.resolve(existing.exports ?? {})
    }
    const instance = this.#newInstance(record)
    const exports = instance.exports ?? {}
    const run = async (): Promise<object> => {
      try {
        await this.#wrapper(record, 'async')(
          exports,
          this.#importMeta(record),
          (specifier: string) => this.#importEdge(record, specifier, 'async'),
          this.#importFor(record),
          (source: unknown) => exportAll(exports, source, this.#reexportsOf(instance)),
          this.#importFor(record),
        )
        instance.status = 'done'
        if (this.onEvaluated !== null) this.#evaluated(record, instance)
        return exports
      } catch (error) {
        instance.status = 'errored'
        instance.error = error
        throw error
      }
    }
    instance.promise = run()
    return instance.promise
  }

  /** The record's wrapper for one evaluation in `mode`, with its scope bindings applied. */
  #wrapper(record: ModuleRecord, mode: Mode): Compiled {
    const compiled = compile(this.#state, record, mode, this.#freshWrappers, this.#run)
    const scope = scopeOf(this.#state, record)
    if (scope.length === 0) return compiled
    return compiled(...this.#scopeValues(record, scope)) as Compiled
  }

  /** The values of `record`'s scope bindings: the dialect's from the file, the CommonJS ones from the record. */
  #scopeValues(record: ModuleRecord, scope: readonly string[]): unknown[] {
    const dialect = this.#state.options.moduleScope?.names ?? []
    let values: Readonly<Record<string, unknown>> | undefined
    return scope.map((name) => {
      if (!dialect.includes(name)) {
        if (name === 'require') return this.#requireFor(record)
        if (name === 'module') return this.#moduleFor(record)
        if (name === '__filename') return record.path
        if (name === '__dirname') return dirname(record.path)
      }
      values ??= this.context.scope?.(record.id) ?? {}
      return Object.hasOwn(values, name) ? values[name] : Reflect.get(globalThis, name)
    })
  }

  /** `record`'s target for `specifier`, from its link when the kind is the one it was linked with. */
  #targetOf(record: ModuleRecord, specifier: string, kind: ResolveKind): Target {
    const linkedKind: ResolveKind = record.format === 'cjs' ? 'require' : 'import'
    if (kind !== linkedKind) return resolveOrMissing(this.#state, specifier, record.path, kind)
    const target = record.resolved.get(specifier)
    if (target !== undefined) return target
    const resolved = resolveOrMissing(this.#state, specifier, record.path, kind)
    setResolved(this.#state, record, specifier, resolved)
    return resolved
  }

  /**
   * The `module` an ES module sees under `injectCjsGlobals`: its own object, never the main one, so
   * `require.main === module` is false for any file the loader runs.
   */
  #moduleFor(record: ModuleRecord): ModuleObject {
    return newModuleObject(record)
  }

  #requireFor(record: ModuleRecord): NodeJS.Require {
    return this.#requireAt(record.path, record)
  }

  /**
   * The `require` of a module at `path`: `record`'s own, or (with none) one that `createRequire` of
   * the registry's `module` class made for a file the registry may hold no record of. That one
   * resolves every name as a `require` whatever `path` runs as (jest-runtime's `resolveCjs`), so
   * an ES module's `createRequire(import.meta.url)` gets a package's CommonJS build.
   */
  #requireAt(path: string, record: ModuleRecord | undefined): NodeJS.Require {
    const native = createRequire(path)
    const exact = record === undefined
    const require = ((specifier: string) =>
      this.requireFrom(specifier, path, record, exact)) as NodeJS.Require
    const fromImporter = this.#state.options.policy.requireResolvePaths === 'importer-relative'
    const resolve = ((specifier: string, options?: { readonly paths?: unknown }) => {
      const paths = options?.paths
      if (!fromImporter && paths !== undefined) {
        // Node answers a builtin before `paths` is read, and then wants an array.
        if (isBuiltin(specifier)) return specifier
        if (!Array.isArray(paths)) {
          throw Object.assign(
            new TypeError(`The property 'options.paths' is invalid. Received ${inspect(paths)}`),
            { code: 'ERR_INVALID_ARG_VALUE' },
          )
        }
      }
      // `paths` are starting points of their own; an absolute name needs none. Jest takes any
      // truthy `paths` there and iterates it (a string by character).
      const listed = isAbsolute(specifier)
        ? undefined
        : fromImporter
          ? importerPaths(paths)
          : Array.isArray(paths)
            ? paths
            : undefined
      const target =
        listed !== undefined
          ? resolveFromPaths(
              this.#state,
              specifier,
              path,
              listed.map(String),
              Array.isArray(paths),
              exact,
            )
          : resolveTarget(this.#state, specifier, path, 'require', exact)
      // A builtin answers with the name as written (`fs` stays `fs`, `node:fs` stays `node:fs`), as
      // Node's and Jest's do; one a name mapper sends a name to answers with its own id.
      if (target.kind === 'builtin' && (listed !== undefined || isBuiltin(specifier))) {
        return specifier
      }
      return target.kind === 'external' ? target.path : target.id
    }) as NodeJS.RequireResolve
    resolve.paths = fromImporter
      ? (specifier: string) => this.#lookupPaths(path, specifier, native)
      : native.resolve.paths
    require.resolve = resolve
    require.cache = native.cache
    require.extensions = native.extensions
    require.main = undefined
    return require
  }

  /**
   * `require.resolve.paths(specifier)` from `path` under `requireResolvePaths: 'importer-relative'`
   * (`importerLookupPaths`). A missing or empty name throws the dialect's text for it, else what
   * Node's own `paths` throws.
   */
  #lookupPaths(path: string, specifier: unknown, native: NodeJS.Require): string[] | null {
    const policy = this.#state.options.policy
    if (specifier === null || specifier === undefined || specifier === '') {
      const code = specifier === '' ? 'resolve-paths-name-empty' : 'resolve-paths-name-missing'
      const message = loaderMessage(policy, code, {})
      if (message === undefined) return native.resolve.paths(specifier as string)
      throw new Error(message)
    }
    return importerLookupPaths(
      path,
      String(specifier),
      this.#state.options.moduleDirectories ?? ['node_modules'],
      (name) => this.#mapperMatches(name, path),
    )
  }

  /** Whether a name-mapper rule takes `name` from `path` (it matched, whether or not it resolved). */
  #mapperMatches(name: string, path: string): boolean {
    const result = this.#state.options.resolver.resolve(name, {
      importer: path,
      kind: 'require',
      conditions: edgeConditions(this.#state.edgeKinds, 'require'),
    })
    return (result.type === 'file' || result.type === 'not-found') && result.mappedBy !== null
  }

  #importMeta(record: ModuleRecord): object {
    // Node's `import.meta` has no prototype.
    return Object.assign(Object.create(null), {
      url: urlOf(record.id, record.path),
      filename: record.path,
      dirname: dirname(record.path),
      main: false,
      resolve: (specifier: string) => {
        const target = resolveOrMissing(this.#state, specifier, record.path, 'import-meta-resolve')
        // Node doesn't look for a relative or absolute file, it answers the URL the specifier
        // names; only a package that isn't found throws.
        if (target.kind === 'missing' && FILE_SPECIFIER.test(specifier)) {
          return new URL(specifier, pathToFileURL(record.path)).href
        }
        if (target.kind === 'missing' || target.kind === 'served') throw target.error
        return target.kind === 'builtin'
          ? target.id
          : target.kind === 'user'
            ? urlOf(target.id)
            : pathToFileURL(target.path).href
      },
    })
  }
}
