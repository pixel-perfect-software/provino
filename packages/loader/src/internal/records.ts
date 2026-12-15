// The worker-wide half of the engine (Track 2 R1 steps 1–2): each user module is transformed and
// compiled once per worker, its static deps are resolved once, and shared externals are loaded
// natively. Records never hold per-file state; that lives in a registry's instances.
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Script } from 'node:vm'
import {
  ignoreRegExp,
  isPipelineFile,
  LATE_IMPORT,
  type ModuleRunnerOutput,
  TransformError,
  toModuleRunner,
  usesModuleRunnerForm,
} from '@provino/transform'
import { openV8Pack, type V8Pack } from '@provino/transform/v8cache'
import type {
  CompiledModuleEvent,
  LoaderOptions,
  ModuleHost,
  ModuleHostResolution,
  ModuleHostSource,
  ModuleId,
  ResolveKind,
  ResolveResult,
  Resolver,
  SourceMapV3,
  TransformRecord,
} from '@provino/types'
import { LoaderError, ModuleNotFoundError } from '../errors.ts'
import { type GraphEdge, inGraph } from '../graph/index.ts'
import { reevaluatesExternals } from '../reevaluation.ts'
import { assetKindOf, assetQueryOf, assetRootOf, assetRunnerSource } from './assets.ts'
import { type ClaimsState, compileClaims, isClaimedExternal } from './claims.ts'
import { compilesImport, createDynamicImports, type DynamicImports } from './dynamic-import.ts'
import {
  createEdgeKindState,
  type EdgeKindState,
  edgeConditions,
  edgeKind,
  type RuntimeCapabilities,
} from './edge-kind.ts'
import {
  conditionalReach,
  createInlineState,
  divergingConditions,
  type InlinePerFileSources,
  type InlineState,
  mappedReach,
  noteMappedTarget,
  servedReach,
  type UserEdges,
} from './inline.ts'
import { loaderMessage } from './messages.ts'
import { DATA, fileOf, HOOKED_URL } from './module-id.ts'
import type { WrapperRunner } from './realm.ts'
import { createReevaluateState, type ReevaluateState } from './reevaluate.ts'
import { NEVER_SOURCE } from './require-esm.ts'
import { blankHashbang, CJS_PARAMS, CJS_WRAPPER, dataSource } from './source.ts'
import { type InlineRules, isEvaluableExternal, isThirdParty, NO_RULES } from './third-party.ts'

/**
 * Where a specifier leads. `missing` is a specifier that doesn't resolve, and `failed` a user module
 * that doesn't transform (a `.css` file, a syntax error): both are recorded when the graph is linked
 * and thrown only when the edge runs, after the mock registry had its say (a `virtual` mock, a
 * factory for `./styles.css`, `try { require('optional') } catch {}`; B13c Gap 7 and the review).
 */
export type Target =
  | { readonly kind: 'user'; readonly id: ModuleId }
  | { readonly kind: 'external'; readonly path: string }
  | { readonly kind: 'builtin'; readonly id: string }
  | { readonly kind: 'missing'; readonly error: ModuleNotFoundError }
  /**
   * A module the dialect serves (`ModuleScope.modules`, Jest's `@jest/globals`): never resolved or
   * loaded, its edge reads the scope's value first (`FileRegistry.#served`). Its `error`, what the
   * edge throws when the scope has no value for it, is made only when read.
   */
  | { readonly kind: 'served'; readonly error: ModuleNotFoundError }
  | { readonly kind: 'failed'; readonly id: ModuleId; readonly error: unknown }

/** A target that leads somewhere loadable. */
export type Found = Extract<Target, { readonly kind: 'user' | 'external' | 'builtin' }>

export type UserFormat = 'esm' | 'cjs' | 'json'

/** A compiled wrapper. With scope bindings it is the outer function, which returns the wrapper. */
export type Compiled = (...args: unknown[]) => unknown

/**
 * A record's wrapper in one mode: the script, compiled once per worker, whose run makes the wrapper
 * function. Each run of the same script makes a new function with feedback of its own, from the
 * script's compiled code: nothing is parsed again (V8 recompiles only a function whose bytecode it
 * flushed, as it would under one wrapper).
 */
export interface WrapperScript {
  readonly script: Script
  /** The function the script's first run made, which a registry shared across files calls again. */
  shared: Compiled | null
}

/** One user module, as every registry in the worker shares it. */
export interface ModuleRecord {
  readonly id: ModuleId
  /** The file it reads: the id less a query or fragment (`fileOf`); the id itself otherwise. */
  readonly path: string
  readonly format: UserFormat
  /** The wrapper source, or the JSON text. */
  readonly source: string
  /** Read on demand: composing it is not free, and nothing asks on a warm run. */
  readonly map: SourceMapV3 | null
  /** Static deps: import specifiers (ESM) or literal `require` specifiers (CJS). */
  readonly deps: readonly string[]
  /** Imports the hoister made late (D38): never linked ahead, loaded when their call runs. */
  readonly lateDeps: readonly string[]
  readonly hasTopLevelAwait: boolean
  /**
   * A node_modules file inlined for a file's mocks (T2.6): transformed as a dependency, so it is
   * never hoisted, and reported to coverage as third party.
   */
  readonly thirdParty: boolean
  /**
   * A CommonJS module that calls `import()`: its source is the module-runner form, which names the
   * call `__vite_ssr_dynamic_import__`, and its wrapper takes that binding as a sixth parameter. A
   * `vm` script has no import callback, so a bare `import()` there fails
   * (`ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING`), and one script is shared by every file's registry,
   * so the call has to reach the registry that evaluated the module through a binding, as an ES
   * module's does.
   */
  readonly dynamicImport: boolean
  /** Its static subgraph has top-level await, so it evaluates with the async wrapper. */
  asyncGraph: boolean
  /**
   * Its static subgraph has a module with late deps (D38), so an `import` of it evaluates async: a
   * late dependency with top-level await then works however the module was reached.
   */
  lateGraph: boolean
  readonly resolved: Map<string, Target>
  linked: boolean
  /** The plain wrapper (`await` stripped from its import calls) and the async one, each compiled on first use. */
  compiledSync: WrapperScript | null
  compiledAsync: WrapperScript | null
  /**
   * The scope bindings this module's source names, in the worker's order (B13c Gap 2): the
   * dialect's per-module names, and for ES modules under `injectCjsGlobals` `require`,
   * `__filename` and `__dirname`. Found by a word scan at the first compile; a module that names
   * none gets no outer function and pays nothing.
   */
  scope: readonly string[] | null
  /** Made by the loader itself (an asset or style file): no source of the project's to cover. */
  builtIn: boolean
  /** The transform cache key of this module's variant (coverage maps V8's scripts by it); empty for JSON. */
  transformKey: string
  /** Characters the wrapper put before the body, once compiled (the same in both modes). */
  wrapperLength: number | null
}

/** The wrapper parameters, in order. ESM gets Vite's linkers and the late import; CJS gets Node's wrapper. */
const DYNAMIC_IMPORT = '__vite_ssr_dynamic_import__'
/**
 * The name of the never-called function a wrapper script opens with under
 * `LoaderOptions.uncountedScripts`: V8's coverage of a script that has a function of this name is
 * left out of a take.
 * @public
 */
export const UNCOUNTED_SCRIPT_MARKER = '__provino_uncounted__'

const ESM_PARAMS = `__vite_ssr_exports__, __vite_ssr_import_meta__, __vite_ssr_import__, ${DYNAMIC_IMPORT}, __vite_ssr_exportAll__, ${LATE_IMPORT}`
/** What an ES module gets under `ModulePolicy.injectCjsGlobals`, when its source names them. */
const CJS_GLOBALS: readonly string[] = CJS_WRAPPER.filter((name) => name !== 'exports')

export function toModuleId(path: string): ModuleId {
  return path as ModuleId
}

/**
 * Whether a resolved file loads natively, shared by the worker: an addon, or a `node_modules` file
 * `inline` doesn't name and no transform takes as a user module.
 */
function isExternal(state: Records, path: string): boolean {
  if (path.endsWith('.node')) return true
  // Under `built-in` an asset or style file is a module the loader makes, wherever it lives: Node
  // would refuse it (`ERR_UNKNOWN_FILE_EXTENSION`).
  if (state.assetRoot !== null && assetKindOf(path) !== null) return false
  return state.claims === null
    ? isThirdParty(path, state.inlineRules)
    : isClaimedExternal(state.claims, path)
}

export interface Records {
  readonly options: LoaderOptions
  /** The node_modules graph and what inlining warned (T2.6). */
  readonly inline: InlineState
  readonly records: Map<ModuleId, ModuleRecord>
  /** A test file's text its caller read (`FileRegistryOptions.entrySource`), until its record takes it, by path. */
  readonly entrySources: Map<string, string>
  /** Native namespaces of shared externals and builtins (`import()`), by path or `node:` id. */
  readonly externals: Map<string, object>
  /** Natively required values of shared externals and builtins, by path or `node:` id. */
  readonly required: Map<string, unknown>
  readonly listeners: Set<(event: CompiledModuleEvent) => void>
  /** The shared externals evaluated per file because their first load read a per-file global (D127). */
  readonly reevaluate: ReevaluateState
  /** Which importers run as ES modules, for `ModulePolicy.edgeResolveKind`. */
  readonly edgeKinds: EdgeKindState
  /** `LoaderOptions.inline`, normalized once. */
  readonly inlineRules: InlineRules
  /** The real root asset URLs are made from, under `ModulePolicy.assetImports` `built-in`; else `null`. */
  readonly assetRoot: string | null
  /** The files the transforms take (`LoaderOptions.transformClaims`); `null` for none. */
  readonly claims: ClaimsState | null
  /**
   * The project files no transform takes (`LoaderOptions.untransformedPatterns`, joined with `|`):
   * transformed as a dependency, so no mock call in them is hoisted; `null` for none.
   */
  readonly untransformed: RegExp | null
  /**
   * Whether a transform takes a project file by its path (`LoaderOptions.transformPatterns`,
   * joined with `|`; none matches nothing); `null` when every project file is taken.
   */
  readonly transformed: ((path: string) => boolean) | null
  /**
   * The conditions that tell the loader's resolution from a native load's (`divergingConditions`),
   * where the policy evaluates externals as Jest's registry does (`reevaluatesExternals`): an
   * external whose closure Node would resolve otherwise is inlined (`conditionalReach`). `null`:
   * none, or the policy loads externals as Node does.
   */
  readonly diverging: ReadonlySet<string> | null
  /**
   * Whether an external whose closure has an edge a name-mapping rule sends elsewhere is inlined
   * (`mappedReach`), and so is the package such a rule sends an edge to (`noteMappedTarget`):
   * `ModulePolicy.mappersReachShared` and a resolver with rules (`LoaderOptions.unmappedResolver`
   * given).
   */
  readonly mapped: boolean
  /** Whether a node_modules file could be evaluated per file (`isEvaluableExternal`), built once. */
  readonly evaluable: (path: string) => boolean
  /**
   * The `node_modules` files a `realm` file inlined untransformed that the dialect runs as they
   * are (no `require-esm` refusal, `Registry`'s `untransformedEsm`): read once per worker.
   */
  readonly untransformedRunnable: Set<string>
  /** `userEdgesOf` for this worker, built once. */
  readonly userEdges: UserEdges
  /** What the per-file set (D132) reads besides its graph, built once. */
  readonly perFileSources: InlinePerFileSources
  /** The scope names a module of each format can be given, in order. */
  readonly scopeNames: { readonly esm: readonly string[]; readonly cjs: readonly string[] }
  /** One word-scan pattern per scope name. */
  readonly scopePatterns: ReadonlyMap<string, RegExp>
  /**
   * The records that name each module id as a `user` target in `resolved` (a reverse edge index,
   * for `markAsyncGraphs`). Only ever added to, as a defence: should `setResolved` overwrite a
   * `user` target, the stale entry costs a record a needless look at its targets, never a missed
   * flag.
   */
  readonly importers: Map<ModuleId, Set<ModuleRecord>>
  /**
   * The records whose `asyncGraph`/`lateGraph` may be behind what their targets say, since
   * `markAsyncGraphs` last ran: one whose `resolved` gained a `user` target, and the importers of a
   * module whose record was made. `markAsyncGraphs` empties it.
   */
  readonly graphsDirty: Set<ModuleRecord>
  /**
   * V8's code cache of the wrapper scripts (`LoaderOptions.codeCache`, B23e), or `null` for none.
   * `wrapperScript` compiles through it; the loader writes what it queued after a file
   * (`CODE_CACHE_WRITE_BATCH`) and when it is disposed.
   */
  readonly codeCache: V8Pack | null
  /**
   * The import callback every wrapper script is compiled with where Node runs `vm` modules, for
   * an `import()` the rewrite never sees (in `eval` or `new Function`); `null` without the flag.
   */
  readonly dynamicImports: DynamicImports | null
  /** The project's module host and what it answered (`LoaderOptions.moduleHost`), or `null` for none. */
  readonly host: HostState | null
}

/**
 * A module host's answers, gathered on the async path (`prepareHosted`) before the synchronous
 * link and `recordFor` read them: the host's hooks are async, the loader's resolve and transform are
 * not. So only what an `import` reaches meets the host; a `require` never does, and one that reaches
 * a module the host owns or transforms throws (`requireRefused`).
 */
export interface HostState {
  readonly host: ModuleHost
  /**
   * By importer, then specifier: the target the host's `resolveId` gave (a virtual importer's
   * resolve from the root included), or `null` when it left the edge to the resolver.
   */
  readonly targets: Map<string, Map<string, Found | null>>
  /** A user module's code as the host made it, or the file's text it left alone, until its record takes it. */
  readonly sources: Map<ModuleId, PreparedSource>
  /** The ids the host was asked to load and transform, once each per worker. */
  readonly asked: Set<ModuleId>
  /** The paths (ids without a query) with no file behind them (`ModuleHostResolution`'s `file: false`). */
  readonly noFile: Set<string>
  /** The ids whose record took the host's code: a `require` of one is refused. */
  readonly hosted: Set<ModuleId>
}

/** What `prepareSource` left for `recordFor`: the host's code, the file's text unchanged, or why it failed. */
type PreparedSource = ModuleHostSource | { readonly text: string } | { readonly error: unknown }

/** The importer a lookup from the root uses (a virtual module has no directory). */
export function rootImporter(root: string): string {
  return join(root, 'index.js')
}

function hostFailed(hook: string, id: string, importer: string, cause: unknown): LoaderError {
  return new LoaderError('LOADER_MODULE_HOST_FAILED', `${hook} failed for ${id} from ${importer}`, {
    cause,
  })
}

/**
 * A `require` (or the sync path under one) reached a module the host owns or transforms: the
 * plugins only run on the async path, so loading it as written would be wrong silently.
 */
export function requireRefused(id: string, why: 'hosted' | 'virtual' | 'first'): LoaderError {
  const text =
    why === 'first'
      ? `${id} was required before an import reached it, so it was loaded without the plugins that transform it: import it instead`
      : why === 'virtual'
        ? `${id} is a module only a plugin can load, and it was required: a require never runs the plugins, import it instead`
        : `${id} is a module the project's plugins transform, and it was required: a require never runs the plugins, import it instead`
  return new LoaderError('LOADER_MODULE_HOST_FAILED', text)
}

/** A host's answer as a target: a module with no file behind it is a user module only the host loads. */
function targetOfAnswer(state: Records, hosted: HostState, answer: ModuleHostResolution): Found {
  if (answer.type === 'file') {
    return isExternal(state, answer.path)
      ? { kind: 'external', path: answer.path }
      : { kind: 'user', id: toModuleId(answer.path) }
  }
  const id = toModuleId(answer.id)
  if (!answer.file) hosted.noFile.add(fileOf(id))
  return { kind: 'user', id }
}

/**
 * The resolver a module-mock registry gets under a module host: an edge the host answered
 * (`prepareHosted`) resolves to the host's target, so a registration's id is the edge's; any other
 * goes to the resolver.
 */
export function hostAwareResolver(host: HostState, resolver: Resolver): Resolver {
  return {
    fingerprint: resolver.fingerprint,
    invalidate: (paths) => {
      resolver.invalidate(paths)
    },
    resolve: (specifier, context) => {
      const target = host.targets.get(context.importer)?.get(specifier)
      if (target == null) return resolver.resolve(specifier, context)
      const path =
        target.kind === 'user' ? target.id : target.kind === 'external' ? target.path : null
      if (path === null) return resolver.resolve(specifier, context)
      return { type: 'file', path, format: 'unknown', packageJson: null, mappedBy: null }
    },
  }
}

/**
 * Asks the module host about an edge an `import` is about to link: its `resolveId` first (a
 * virtual or `\0` id is a user module the host owns), then, for the user module the edge leads to,
 * its `load` (else the file) through its `transform`. `resolveOrMissing` and `recordFor` read the
 * answers. Only called with a host: a caller checks `state.host` first, so a run without one pays
 * no `await` for it. `runner` is the runner's own load (a test or setup file): a specifier the host
 * declines then prepares the file `resolveRunnerTarget` loads, not the resolver's alias of it.
 */
export async function prepareHosted(
  state: Records,
  hosted: HostState,
  specifier: string,
  importer: string,
  runner = false,
): Promise<void> {
  if (specifier.startsWith(DATA)) return
  let byImporter = hosted.targets.get(importer)
  if (byImporter === undefined) {
    byImporter = new Map()
    hosted.targets.set(importer, byImporter)
  }
  let target = byImporter.get(specifier)
  if (target === undefined) {
    let answer: ModuleHostResolution | null
    try {
      answer = await hosted.host.resolveId(specifier, importer)
    } catch (cause) {
      throw hostFailed('resolveId', specifier, importer, cause)
    }
    if (answer !== null) {
      target = targetOfAnswer(state, hosted, answer)
    } else if (hosted.noFile.has(importer)) {
      // A virtual module has no directory: what the host leaves alone resolves from the root.
      const found = resolveOrMissing(state, specifier, rootImporter(state.options.root), 'import')
      target = found.kind === 'missing' || found.kind === 'served' ? null : found
    } else {
      target = null
    }
    byImporter.set(specifier, target)
  }
  let found: Target
  if (target !== null) found = target
  else if (runner) {
    try {
      found = resolveRunnerTarget(state, specifier, importer, 'import')
    } catch {
      found = resolveOrMissing(state, specifier, importer, 'import')
    }
  } else found = resolveOrMissing(state, specifier, importer, 'import')
  if (found.kind === 'user') await prepareSource(state, hosted, found.id, importer)
}

async function prepareSource(
  state: Records,
  hosted: HostState,
  id: ModuleId,
  importer: string,
): Promise<void> {
  if (hosted.asked.has(id)) return
  hosted.asked.add(id)
  const path = fileOf(id)
  // JSON, an addon and a node_modules file the loader inlines are never the host's (Vitest leaves
  // dependencies to Node).
  if (NEVER_SOURCE.test(path) || isThirdParty(path, state.inlineRules)) return
  // A record made before the host was asked (a `require`'s): it can't take the host's code now.
  const made = state.records.get(id)
  let loaded: ModuleHostSource | null
  try {
    loaded = await hosted.host.load(id)
  } catch (cause) {
    hosted.sources.set(id, { error: hostFailed('load', id, importer, cause) })
    return
  }
  if (loaded === null && hosted.noFile.has(path)) {
    hosted.sources.set(id, {
      error: new LoaderError(
        'LOADER_MODULE_HOST_FAILED',
        `a plugin resolved "${id}" and no plugin's load hook loaded it`,
      ),
    })
    return
  }
  let text: string | undefined
  let transformed: ModuleHostSource | null
  try {
    if (loaded === null) text = takeEntrySource(state, id, path) ?? readFileSync(path, 'utf8')
    transformed = await hosted.host.transform(loaded?.code ?? text ?? '', id)
  } catch (cause) {
    hosted.sources.set(id, { error: hostFailed('transform', id, importer, cause) })
    return
  }
  const source = transformed ?? loaded
  if (made !== undefined) {
    if (source !== null) throw requireRefused(id, 'first')
    return
  }
  if (source !== null) hosted.sources.set(id, source)
  else if (text !== undefined) hosted.sources.set(id, { text })
}

/**
 * A test file's end writes the wrapper scripts the code cache queued once this many are waiting;
 * the loader's dispose writes the rest. So a worker's first file, which compiles the shared graph,
 * leaves its entries at once (a worker killed later keeps them), and a later file that compiled only
 * itself and a few modules adds no pack of its own.
 */
export const CODE_CACHE_WRITE_BATCH = 64

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** `runtime` is what this Node can do, probed when first asked for; a test passes its own. */
export function createRecords(options: LoaderOptions, runtime?: RuntimeCapabilities): Records {
  const dialect = options.moduleScope?.names ?? []
  const esm = [
    ...dialect,
    ...(options.policy.injectCjsGlobals
      ? CJS_GLOBALS.filter((name) => !dialect.includes(name))
      : []),
  ]
  const scopePatterns = new Map(
    esm.map((name) => [name, new RegExp(`(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`)]),
  )
  const inline = createInlineState()
  const externals = new Map<string, object>()
  const required = new Map<string, unknown>()
  const edgeKinds = createEdgeKindState(options, runtime)
  const inlineRules = options.inline ?? NO_RULES
  const claims = compileClaims(options, { edgeKinds, inline, inlineRules, required, externals })
  const evaluable = (path: string): boolean => isEvaluableExternal(path, inlineRules)
  const userEdges: UserEdges = (path) => userEdgesOf(state, path)
  const served = options.moduleScope?.modules ?? []
  const diverging = reevaluatesExternals(options.policy) ? divergingConditions(options) : null
  const mapped = options.policy.mappersReachShared && options.unmappedResolver !== undefined
  const state: Records = {
    options,
    inline,
    records: new Map(),
    entrySources: new Map(),
    externals,
    required,
    listeners: new Set(),
    reevaluate: createReevaluateState(),
    edgeKinds,
    inlineRules,
    assetRoot: options.policy.assetImports === 'built-in' ? assetRootOf(options.root) : null,
    claims,
    untransformed: ignoreRegExp(options.untransformedPatterns ?? []),
    untransformedRunnable: new Set(),
    transformed: transformedBy(options.transformPatterns),
    diverging,
    mapped,
    evaluable,
    userEdges,
    perFileSources: {
      claimed: claims?.users ?? [],
      mapped: inline.mappedSeeds,
      loaded: required,
      keep: evaluable,
      userEdges,
      // Inlined in every file, for a served module, for Node's other resolution or for a mapping
      // rule (in its closure, or sending an edge to it): never Node's copy.
      elsewhere:
        served.length === 0 && diverging === null && !mapped
          ? null
          : (path) =>
              inGraph(path) &&
              ((served.length > 0 && servedReach(inline, options, path, served, userEdges)) ||
                (diverging !== null &&
                  conditionalReach(inline, options, path, diverging, userEdges)) ||
                (mapped &&
                  (inline.mappedTargets.has(path) ||
                    mappedReach(inline, options, path, userEdges)))),
    },
    scopeNames: { esm, cjs: dialect },
    scopePatterns,
    importers: new Map(),
    graphsDirty: new Set(),
    codeCache: options.codeCache == null ? null : openV8Pack({ dir: options.codeCache }),
    dynamicImports: createDynamicImports(),
    host:
      options.moduleHost === undefined
        ? null
        : {
            host: options.moduleHost,
            targets: new Map(),
            sources: new Map(),
            asked: new Set(),
            noFile: new Set(),
            hosted: new Set(),
          },
  }
  return state
}

/**
 * The error for a specifier that doesn't resolve: the dialect's `module-not-found` text, with
 * Node's code for the kind of call (`MODULE_NOT_FOUND` for `require`, else `ERR_MODULE_NOT_FOUND`).
 */
function notFound(
  state: Records,
  specifier: string,
  importer: string,
  kind: ResolveKind,
  miss?: Extract<ResolveResult, { readonly type: 'not-found' }>,
): ModuleNotFoundError {
  const from = relative(state.options.root, importer).split(sep).join('/')
  const message =
    (miss === undefined ? undefined : mapperMissMessage(state, specifier, miss)) ??
    loaderMessage(state.options.policy, 'module-not-found', { specifier, from, importer }) ??
    `Cannot find module '${specifier}' imported from ${importer}`
  return new ModuleNotFoundError(
    kind === 'require' ? 'MODULE_NOT_FOUND' : 'ERR_MODULE_NOT_FOUND',
    message,
  )
}

/**
 * The text for a name-mapper rule that matched with no target resolving, or `undefined` when the
 * miss isn't one, or the dialect has no text for it.
 */
function mapperMissMessage(
  state: Records,
  specifier: string,
  miss: Extract<ResolveResult, { readonly type: 'not-found' }>,
): string | undefined {
  const { mappedBy, declared, tried } = miss
  const { formatMapperMiss } = state.options
  if (formatMapperMiss === undefined || mappedBy === null || declared === undefined) {
    return undefined
  }
  return formatMapperMiss({
    specifier,
    rule: mappedBy,
    declared,
    tried,
    resolver: state.options.resolverName,
  })
}

/**
 * Whether a name-mapper rule takes over a served module (`ModuleScope.mappable`): the rule matches,
 * whether or not its target resolves.
 */
export function mapperTakes(
  state: Records,
  specifier: string,
  importer: string,
  kind: ResolveKind,
): boolean {
  if (state.options.moduleScope?.mappable?.includes(specifier) !== true) return false
  const result = state.options.resolver.resolve(specifier, {
    importer,
    kind,
    conditions: edgeConditions(state.edgeKinds, kind),
  })
  return (result.type === 'file' || result.type === 'not-found') && result.mappedBy !== null
}

/**
 * Resolves `specifier` from `importer` to a target; one that doesn't resolve is `missing`. The edge
 * resolves as the kind `ModulePolicy.edgeResolveKind` gives it from `kind` and its importer (a
 * mock call's specifier, `exact`, as `kind` itself: `ModulePolicy.mockResolveKind`).
 */
export function resolveOrMissing(
  state: Records,
  specifier: string,
  importer: string,
  written: ResolveKind,
  exact = false,
): Found | Extract<Target, { readonly kind: 'missing' | 'served' }> {
  // What the module host's `resolveId` answered for this edge on the async path (`prepareHosted`).
  if (state.host !== null) {
    const hosted = state.host.targets.get(importer)?.get(specifier)
    if (hosted != null) return hosted
  }
  const kind = exact ? written : edgeKind(state.edgeKinds, importer, written)
  // A module the dialect serves (`@jest/globals`) is never resolved or loaded: its edge reads the
  // scope's value first (`FileRegistry.#mockOf`), as Jest answers `@jest/globals` before the
  // mapper, the resolver and the mocks.
  if (
    state.options.moduleScope?.modules?.includes(specifier) === true &&
    !mapperTakes(state, specifier, importer, kind)
  ) {
    return {
      kind: 'served',
      get error() {
        return notFound(state, specifier, importer, kind)
      },
    }
  }
  // A `data:` URL names its own source: nothing to resolve (`recordFor` decodes it).
  if (specifier.startsWith(DATA)) return { kind: 'user', id: toModuleId(specifier) }
  // A package with no entry for the importer's kind (an `import`-only one) is `missing`, as in
  // Jest, so a virtual mock or a mapper can still stand in for it.
  const result = state.options.resolver.resolve(specifier, {
    importer,
    kind,
    conditions: edgeConditions(state.edgeKinds, kind),
  })
  const found = foundOf(state, result)
  // A node_modules package a rule maps to, where Node would load another file, is inlined in every
  // file with the packages that require the mapped name (`noteMappedTarget`). Only where the policy
  // evaluates externals per file: otherwise the per-file set can't carry the importers that stay
  // shared, and the target alone per file would be a second copy beside theirs.
  if (
    state.mapped &&
    reevaluatesExternals(state.options.policy) &&
    found?.kind === 'external' &&
    result.type === 'file' &&
    result.mappedBy !== null
  ) {
    noteMappedTarget(
      state.inline,
      state.options,
      specifier,
      kind,
      importer,
      result.path,
      state.evaluable,
    )
  }
  if (found !== undefined) return found
  return {
    kind: 'missing',
    error: notFound(
      state,
      specifier,
      importer,
      kind,
      result.type === 'not-found' ? result : undefined,
    ),
  }
}

/** The target a resolution names, or `undefined` for a miss (or a virtual module). */
function foundOf(state: Records, result: ResolveResult): Found | undefined {
  if (result.type === 'builtin') return { kind: 'builtin', id: result.id }
  if (result.type !== 'file') return undefined
  if (result.format === 'addon' || isExternal(state, result.path)) {
    return { kind: 'external', path: result.path }
  }
  return { kind: 'user', id: toModuleId(result.path) }
}

/** The package name a bare specifier starts with (`@scope/name` or `name`), else `undefined`. */
function packageNameOf(specifier: string): string | undefined {
  if (specifier === '' || specifier.startsWith('.') || specifier.startsWith('#')) return undefined
  const parts = specifier.split('/')
  const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
  return name === '' ? undefined : name
}

/**
 * What the importing file's own package answers for `specifier`: a `#imports` name, or its own
 * name (self-reference). A bare name that resolves into another package is not an answer.
 */
function ownPackageTarget(
  state: Records,
  specifier: string,
  importer: string,
  kind: ResolveKind,
  conditions: readonly string[],
): Found | undefined {
  const isImport = specifier.startsWith('#')
  const name = isImport ? undefined : packageNameOf(specifier)
  if (!isImport && name === undefined) return undefined
  const result = state.options.resolver.resolve(specifier, { importer, kind, conditions })
  if (isImport) return foundOf(state, result)
  if (result.type !== 'file' || result.packageJson === null) return undefined
  const packageDir = dirname(result.packageJson)
  if (!importer.startsWith(packageDir + sep)) return undefined
  try {
    const manifest: unknown = JSON.parse(readFileSync(result.packageJson, 'utf8'))
    const manifestName =
      typeof manifest === 'object' && manifest !== null && 'name' in manifest
        ? manifest.name
        : undefined
    return manifestName === name ? foundOf(state, result) : undefined
  } catch {
    return undefined
  }
}

/**
 * `require.resolve(specifier, { paths })` from `importer`: each listed directory in turn, as
 * `ModulePolicy.requireResolvePaths` says, else throws `MODULE_NOT_FOUND`. A specifier that is an
 * absolute path ignores `paths` (the caller resolves it as usual). `listable` is false when
 * `paths` was no array but something iterable (a string): its miss cannot be listed, as in Jest.
 * `exact`: resolved as a `require` whatever the importer runs as (`resolveOrMissing`'s).
 */
export function resolveFromPaths(
  state: Records,
  specifier: string,
  importer: string,
  paths: readonly string[],
  listable = true,
  exact = false,
): Found {
  const kind = exact ? 'require' : edgeKind(state.edgeKinds, importer, 'require')
  const conditions = edgeConditions(state.edgeKinds, kind)
  const { resolver, policy } = state.options
  const fromImporter = policy.requireResolvePaths === 'importer-relative'
  if (fromImporter) {
    // A name-mapper rule answers first, and one that matches with no target resolving is its miss.
    const mapped = resolver.resolve(specifier, { importer, kind, conditions })
    if ((mapped.type === 'file' || mapped.type === 'not-found') && mapped.mappedBy !== null) {
      const found = foundOf(state, mapped)
      if (found !== undefined) return found
      throw notFound(
        state,
        specifier,
        importer,
        kind,
        mapped.type === 'not-found' ? mapped : undefined,
      )
    }
  }
  if (!fromImporter) {
    // Node answers the importing package's own `#imports` and its own name before it looks in
    // any listed directory.
    const own = ownPackageTarget(state, specifier, importer, kind, conditions)
    if (own !== undefined) return own
  }
  for (const path of paths) {
    const directory = fromImporter ? resolve(dirname(importer), path) : resolve(path)
    const found = foundOf(
      state,
      resolver.resolve(specifier, {
        importer,
        kind,
        conditions,
        fromDirectory: directory,
        // The directory itself is where a bare name is looked up last (`importer-relative`); Node
        // looks only in the `node_modules` above it.
        lookupPaths: fromImporter ? [directory] : [],
      }),
    )
    if (found !== undefined) return found
  }
  // Jest prints `['${paths.join("', '")}']`: an empty list is one empty quoted entry.
  const listed = `'${paths.join("', '")}'`
  if (!listable && policy.requireResolvePaths === 'importer-relative') {
    throw new TypeError('options.paths.join is not a function')
  }
  const message = loaderMessage(policy, 'resolve-paths-not-found', {
    specifier,
    paths: listed,
    importer,
  })
  if (message === undefined) throw notFound(state, specifier, importer, kind)
  throw new ModuleNotFoundError('MODULE_NOT_FOUND', message)
}

/**
 * Resolves `specifier` from `importer` to a target, or throws `ERR_MODULE_NOT_FOUND`
 * (`MODULE_NOT_FOUND` for `require`). `exact`: as `kind` itself (`resolveOrMissing`'s).
 */
export function resolveTarget(
  state: Records,
  specifier: string,
  importer: string,
  kind: ResolveKind,
  exact = false,
): Found {
  const target = resolveOrMissing(state, specifier, importer, kind, exact)
  if (target.kind === 'missing' || target.kind === 'served') throw target.error
  return target
}

/**
 * The target of a path the runner itself loads (a test file, a setup file): when it names a file
 * that exists it is loaded as itself, never through the resolver's extension alias (which would
 * send `a.test.cjs` to a `a.test.cts` beside it). Anything else resolves as an edge does.
 */
export function resolveRunnerTarget(
  state: Records,
  specifier: string,
  importer: string,
  kind: ResolveKind,
): Found {
  if (isAbsolute(specifier) && state.host?.targets.get(importer)?.get(specifier) == null) {
    try {
      if (statSync(specifier, { throwIfNoEntry: false })?.isFile() === true) {
        const path = realpathSync(specifier)
        return specifier.endsWith('.node') || isExternal(state, path)
          ? { kind: 'external', path }
          : { kind: 'user', id: toModuleId(path) }
      }
    } catch {
      // not a readable file: the resolver words the miss
    }
  }
  return resolveTarget(state, specifier, importer, kind)
}

/**
 * The target behind an id the module-mock registry hands back (`loadActual`): `node:<name>` is a
 * builtin, a path under `node_modules` that `inline` doesn't match and no transform takes (or an
 * addon) is an external, any other path a user module.
 */
export function targetOfId(state: Records, id: string): Found {
  if (id.startsWith('node:')) return { kind: 'builtin', id }
  if (isExternal(state, id)) return { kind: 'external', path: id }
  return { kind: 'user', id: toModuleId(id) }
}

/**
 * The edges of the user module at `path` as the loader holds them: its static deps (and the late
 * ones) resolved from it, as an edge would. `null` when its file does not compile. Used to follow
 * a closure of node_modules files through a workspace package linked into them (T2.6).
 */
export function userEdgesOf(state: Records, path: string): readonly GraphEdge[] | null {
  let record: ModuleRecord
  try {
    record = recordFor(state, toModuleId(path), false)
  } catch {
    return null
  }
  const kind = record.format === 'cjs' ? 'require' : 'import'
  return [...record.deps, ...record.lateDeps].map((specifier): GraphEdge => {
    let target: string | null = null
    try {
      const found = resolveOrMissing(state, specifier, path, kind)
      if (found.kind === 'user') target = found.id
      else if (found.kind === 'external') target = found.path
      else if (found.kind === 'builtin') target = found.id
    } catch {
      // A resolver that throws leaves the edge unresolved, as the graph's own would.
    }
    return { specifier, kind, target }
  })
}

/** The key of an external or builtin in `externals` and `required`. */
export function externalKey(target: Target): string {
  if (target.kind === 'builtin') return target.id
  if (target.kind === 'external') return target.path
  throw new Error(`${target.kind} is not an external`)
}

/**
 * What the transforms see of a module the host made: a file whose extension the pipeline routes
 * keeps its path; any other (`.vue`) is JavaScript (`<file>.mjs`), and one with no file behind it a
 * module in the root.
 */
function hostedFilename(root: string, host: HostState, path: string): string {
  if (isPipelineFile(path)) return path
  return host.noFile.has(path) ? join(root, '[virtual].mjs') : `${path}.mjs`
}

/** The text the caller read for this test file, once: only the file's own id takes it. */
function takeEntrySource(state: Records, id: ModuleId, path: string): string | undefined {
  if (id !== path || state.entrySources.size === 0) return undefined
  let key = path
  let text = state.entrySources.get(key)
  if (text === undefined) {
    // The resolver gives a real path; a file named through a symlinked directory is the same file.
    for (const given of state.entrySources.keys()) {
      if (basename(given) !== basename(path)) continue
      try {
        if (realpathSync(given) !== path) continue
      } catch {
        continue
      }
      key = given
      text = state.entrySources.get(given)
      break
    }
  }
  if (text !== undefined) state.entrySources.delete(key)
  return text
}

/** `LoaderOptions.transformPatterns` as a test of a path; `null` when every project file is taken. */
function transformedBy(
  patterns: readonly string[] | undefined,
): ((path: string) => boolean) | null {
  if (patterns === undefined) return null
  // Each pattern on its own, as Jest tests them: joined, a numbered backreference would count the
  // groups of the patterns before it.
  const each = patterns.map((pattern) => new RegExp(pattern))
  return (path) => each.some((pattern) => pattern.test(path))
}

/**
 * A project file no transform takes: one `transformIgnorePatterns` match, or one no `transform`
 * pattern matches (Jest's `ScriptTransformer` runs nothing on either).
 */
function takenByNoTransform(state: Records, path: string): boolean {
  return (
    state.untransformed?.test(path) === true ||
    (state.transformed !== null && !state.transformed(path))
  )
}

/** Transforms a user module once per worker. */
export function recordFor(state: Records, id: ModuleId, isTest: boolean): ModuleRecord {
  const existing = state.records.get(id)
  if (existing !== undefined) return existing
  const path = fileOf(id)
  // The module host's code for it (`prepareHosted`), the file's text it read and left alone, or
  // why the host failed it (kept, so every edge to it fails the same way).
  const host = state.host
  let hosted: ModuleHostSource | undefined
  let readText: string | undefined
  if (host !== null) {
    const prepared = host.sources.get(id)
    if (prepared === undefined) {
      if (host.noFile.has(path)) throw requireRefused(id, 'virtual')
    } else if ('error' in prepared) {
      throw prepared.error
    } else if ('text' in prepared) {
      readText = prepared.text
    } else {
      hosted = prepared
    }
  }
  // A `data:` URL is a user module whose source is the URL itself: evaluated per registry, as
  // jest-runtime evaluates one per test file, where Node's own `import()` shares it (compat).
  const data = path.startsWith(DATA) ? dataSource(path) : null
  const thirdParty = isThirdParty(path, state.inlineRules)
  // Under `built-in` the loader makes the module of an asset or style file, unless a transform the
  // project configured takes it.
  const assetKind =
    data === null &&
    hosted === undefined &&
    state.assetRoot !== null &&
    state.options.transformer.handles?.(path) !== true
      ? assetKindOf(path)
      : null
  const query = assetKind === null ? null : assetQueryOf(id.slice(path.length))
  // An asset or style module is read only under `?raw`, as text: it may be binary.
  const text =
    hosted !== undefined
      ? hosted.code
      : data !== null
        ? data.text
        : assetKind !== null && query !== 'raw'
          ? ''
          : (readText ?? takeEntrySource(state, id, path) ?? readFileSync(path, 'utf8'))
  // What the transforms see: a data: module is JavaScript, named as a module in the root; so is a
  // virtual one, and a hosted file whose extension the pipeline doesn't route (`.vue`) is JavaScript.
  const filename =
    data !== null
      ? join(state.options.root, '[data].mjs')
      : host === null || hosted === undefined
        ? path
        : hostedFilename(state.options.root, host, path)
  let record: ModuleRecord
  let transformKeyOf = ''
  if (assetKind !== null && state.assetRoot !== null) {
    // Built in (`ModulePolicy.assetImports`): never transformed, cached or instrumented, and
    // never reported to coverage.
    record = makeRecord(
      id,
      path,
      'esm',
      assetRunnerSource(assetKind, state.assetRoot, path, query, text),
      () => null,
      [],
      [],
      false,
      false,
    )
    record.builtIn = true
  } else if (data?.json === true || path.endsWith('.json')) {
    record = makeRecord(id, path, 'json', text, () => null, [], [], false, false)
  } else if (/\.(?:wasm|node)$/.test(path)) {
    throw new LoaderError('LOADER_UNSUPPORTED_MODULE', `cannot load ${path} as a user module`)
  } else {
    const transformed = state.options.transformer.transform({
      filename,
      source: text,
      // A file no transform takes (Jest's `transformIgnorePatterns` matching a project file, or no
      // `transform` pattern matching it) runs as written there: Provino still strips it, but hoists
      // and checks nothing, as a dependency.
      role:
        thirdParty || takenByNoTransform(state, path) ? 'dependency' : isTest ? 'test' : 'source',
      consumer: 'import',
      instrument: state.options.shouldInstrument?.(path) === true,
    })
    transformKeyOf = transformed.cacheKey
    const error = transformed.diagnostics.find((diagnostic) => diagnostic.severity === 'error')
    if (error?.thrown !== undefined) {
      // A hosted transformer threw: its own error is what the file fails with, the class it threw
      // as the name (a thrown string has none) and its message as it was, which already names the file.
      const message =
        loaderMessage(state.options.policy, 'transformer-failed', {
          file: path,
          message: error.message,
        }) ?? error.message
      const failure = new LoaderError(
        'LOADER_TRANSFORM_FAILED',
        error.codeFrame === undefined ? message : `${message}\n\n${error.codeFrame}`,
      )
      failure.name = error.thrown.name ?? 'Error'
      throw failure
    }
    if (error !== undefined) {
      const where = error.loc === undefined ? '' : `:${error.loc.line}:${error.loc.column}`
      const message =
        loaderMessage(state.options.policy, 'transform-failed', {
          file: path,
          where,
          message: error.message,
        }) ?? `${path}${where}: ${error.message}`
      throw new LoaderError(
        'LOADER_TRANSFORM_FAILED',
        error.codeFrame === undefined ? message : `${message}\n\n${error.codeFrame}`,
      )
    }
    // A file whose only module syntax is `import()` has no static form (`unknown`), and `import()`
    // fails in a CommonJS `vm` script, so it runs in module form (B13c Gap 6).
    if (usesModuleRunnerForm(transformed)) {
      const runner = runnerFormOf(filename, path, transformed)
      record = makeRecord(
        id,
        path,
        'esm',
        runner.code,
        () => runner.map,
        runner.deps,
        transformed.lateDeps,
        transformed.hasTopLevelAwait,
        thirdParty,
      )
    } else {
      const requires = transformed.imports
        .filter((entry) => entry.kind === 'require')
        .map((entry) => entry.specifier)
      // A CommonJS file that calls `import()` keeps its CommonJS form with the call rewritten to a
      // binding the wrapper takes (`ModuleRecord.dynamicImport`); the runner form of a CommonJS
      // file is that rewrite and nothing else.
      // Any `import()`, a computed one too: the rewrite takes every call.
      const dynamicImport = transformed.hasDynamicImport
      const source = dynamicImport
        ? runnerFormOf(filename, path, transformed, { commonjs: true })
        : transformed
      record = makeRecord(
        id,
        path,
        'cjs',
        source.code,
        () => source.map,
        requires,
        [],
        false,
        thirdParty,
        dynamicImport,
      )
    }
  }
  if (record.format !== 'json') record.transformKey = transformKeyOf
  state.records.set(id, record)
  if (host !== null) {
    if (hosted !== undefined) host.hosted.add(id)
    host.sources.delete(id)
  }
  // A record that already names this id (a target resolved before its module was transformed, or a
  // module dropped and made again) now has a dep to read.
  const importers = state.importers.get(id)
  if (importers !== undefined) for (const importer of importers) state.graphsDirty.add(importer)
  return record
}

/**
 * `toModuleRunner`, except that the parser's report of a syntax error is thrown as the
 * `SyntaxError` Node and V8's own compile give for it (a plain-JavaScript file is parsed here
 * first, since the pipeline never reads it): the parser's message and `file:line:column`, the
 * `TransformError` as the cause. The class is the worker's global one, the realm the module's
 * code sees (there is no `realm` tier). Any other failure is thrown as it is. `filename` is what
 * the transform is given (a `data:` module's is a stand-in path in the root); `path` is what the
 * error names: the file, or a `data:` module's own URL.
 */
function runnerFormOf(
  filename: string,
  path: string,
  record: TransformRecord,
  options?: { readonly commonjs?: boolean },
): ModuleRunnerOutput {
  try {
    return toModuleRunner(filename, record, options)
  } catch (error) {
    if (error instanceof TransformError && error.parse !== undefined) {
      const { reason, line, column } = error.parse
      throw new SyntaxError(`${reason} (${path}:${line}:${column})`, { cause: error })
    }
    throw error
  }
}

function makeRecord(
  id: ModuleId,
  path: string,
  format: UserFormat,
  source: string,
  mapOf: () => SourceMapV3 | null,
  deps: readonly string[],
  lateDeps: readonly string[],
  hasTopLevelAwait: boolean,
  thirdParty: boolean,
  dynamicImport = false,
): ModuleRecord {
  return {
    id,
    path,
    format,
    source,
    get map() {
      return mapOf()
    },
    deps,
    lateDeps,
    hasTopLevelAwait,
    thirdParty,
    dynamicImport,
    asyncGraph: hasTopLevelAwait,
    lateGraph: lateDeps.length > 0,
    resolved: new Map(),
    linked: false,
    compiledSync: null,
    compiledAsync: null,
    scope: null,
    builtIn: false,
    transformKey: '',
    wrapperLength: null,
  }
}

/**
 * An `import()` of a URL the resolver missed and no mock answered: a scheme a `module.registerHooks`
 * hook may serve is Node's to load, as an `import()` outside the loader would be (compat). Anything
 * else, and a scheme Node refuses or finds nothing behind, throws `notFound`, the loader's own error.
 */
export async function importServedByHooks(specifier: string, notFound: unknown): Promise<object> {
  if (!HOOKED_URL.test(specifier)) throw notFound
  try {
    return (await import(specifier)) as object
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code
    if (code === 'ERR_UNSUPPORTED_ESM_URL_SCHEME' || code === 'ERR_MODULE_NOT_FOUND') throw notFound
    throw error
  }
}

/**
 * Preloads a shared external natively with `import()`, for the async path under `interopDefault:
 * 'node'` (Node's own namespaces). Under `babel` nothing is preloaded: the edge `require`s the
 * external when it runs, as Jest's CommonJS output does, so a mocked package never loads.
 */
export async function preloadAsync(
  state: Records,
  target: Target,
  firstLoad: FirstLoad | undefined,
  inlinedHere: InlinedHere | undefined,
): Promise<void> {
  if (target.kind !== 'external' && target.kind !== 'builtin') return
  if (state.options.policy.interopDefault !== 'node') return
  // So is one the asking registry inlines after a reset (D262): its edge evaluates the file's own
  // copy, so a native load here would evaluate it once more, or fail on a graph that awaits.
  if (target.kind === 'external' && inlinedHere !== undefined && inlinedHere(target.path)) {
    return linkInlinedExternal(state, target.path, firstLoad, inlinedHere)
  }
  // An external evaluated per file is inlined at its edge, even one an earlier file preloaded (a
  // namespace kept for it is no longer read): a native load here is thrown away. Its records say
  // whether its graph awaits, once what it imports is preloaded.
  if (
    firstLoad !== undefined &&
    target.kind === 'external' &&
    state.reevaluate.active.has(target.path)
  ) {
    return linkInlinedExternal(state, target.path, firstLoad, inlinedHere)
  }
  // So is one inlined in every file (a served module, Node's other resolution or a mapping rule in
  // its closure): a native load here would evaluate the copy the edge never takes, or fail on a name
  // only a rule finds.
  if (target.kind === 'external' && inlinedEverywhere(state, target.path)) {
    return linkInlinedExternal(state, target.path, firstLoad, inlinedHere)
  }
  const key = externalKey(target)
  if (state.externals.has(key)) return
  if (firstLoad !== undefined && target.kind === 'external') firstLoad(target.path)
  const specifier = target.kind === 'builtin' ? target.id : pathToFileURL(target.path).href
  const namespace: object = await import(specifier)
  state.externals.set(key, namespace)
}

/**
 * Whether the external at `path` is inlined in every file for a reason the worker keeps
 * (`Records.perFileSources.elsewhere`: `servedReach`, `conditionalReach`, `mappedReach`), as the
 * registry's `#decideInline` answers it, so the preload never loads it natively.
 */
function inlinedEverywhere(state: Records, path: string): boolean {
  const elsewhere = state.perFileSources.elsewhere
  return elsewhere !== null && !path.endsWith('.node') && elsewhere(path)
}

/**
 * Links `path`, an external inlined at its edge (evaluated per file, `active`, inlined in every
 * file, `inlinedEverywhere`, or by the asking registry, `inlinedHere`) and so never preloaded, as its edge will link it, with every such
 * external its ES modules import, and preloads the other externals they
 * import (`preloadAsync`), as a user module's link does: so an edge of it to a shared package finds
 * Node's namespace, and a shared package whose graph awaits, in this package or another, is found
 * the way any other is, by the `require` Node refuses for it (`awaitingExternals`). Nothing of the
 * active ones is evaluated. Then every record the walk linked whose graph reaches one that awaits
 * joins `awaitingExternals` and takes `asyncGraph`, to a fixed point, so a member of a cycle the walk
 * reached before the await was found is marked too; its importers wait for it.
 */
async function linkInlinedExternal(
  state: Records,
  path: string,
  firstLoad: FirstLoad | undefined,
  inlinedHere: InlinedHere | undefined,
): Promise<void> {
  const awaiting = state.reevaluate.awaitingExternals
  const walked: ModuleRecord[] = []
  const seen = new Set<string>()
  const stack = [path]
  while (stack.length > 0) {
    const file = stack.pop()
    if (file === undefined || seen.has(file)) continue
    seen.add(file)
    const record = recordFor(state, toModuleId(file), false)
    if (record.format !== 'esm') continue
    linkSync(state, record)
    // Marked already, with what it imports: nothing below it can change its answer.
    if (record.asyncGraph && awaiting.has(file)) continue
    walked.push(record)
    for (const target of record.resolved.values()) {
      if (target.kind !== 'external') continue
      if (
        (firstLoad !== undefined && state.reevaluate.active.has(target.path)) ||
        inlinedEverywhere(state, target.path) ||
        (inlinedHere !== undefined && inlinedHere(target.path))
      ) {
        stack.push(target.path)
      } else {
        await preloadAsync(state, target, firstLoad, inlinedHere)
      }
    }
  }
  let changed = true
  while (changed) {
    changed = false
    for (const record of walked) {
      // One `learnUnwatchable` put in `awaitingExternals` (Node refused it) has no flag of its own yet.
      const awaits =
        awaiting.has(record.path) || record.asyncGraph || importsAwaiting(state, record)
      if (!awaits || (record.asyncGraph && awaiting.has(record.path))) continue
      awaiting.add(record.path)
      changed = true
      if (record.asyncGraph) continue
      record.asyncGraph = true
      for (const importer of state.importers.get(record.id) ?? []) state.graphsDirty.add(importer)
    }
  }
}

/** Whether `record` imports an external whose graph awaits (`awaitingExternals`). */
function importsAwaiting(state: Records, record: ModuleRecord): boolean {
  for (const target of record.resolved.values()) {
    if (target.kind === 'external' && state.reevaluate.awaitingExternals.has(target.path)) {
      return true
    }
  }
  return false
}

/** Marks `record` for `markAsyncGraphs` when `target` is an external whose graph awaits. */
function dirtyIfAwaiting(state: Records, record: ModuleRecord, target: Target): void {
  if (target.kind === 'external' && state.reevaluate.awaitingExternals.has(target.path)) {
    state.graphsDirty.add(record)
  }
}

/**
 * The watched first native load of an external (D127) that a registry evaluating externals per
 * file passes to `linkAsync` and `preloadAsync`, `undefined` for any other: a synchronous
 * `require` of the file the preload's `import()` then takes the namespace of. It loads nothing
 * already loaded or not evaluable, and leaves a file `require` can't evaluate to `import()` (one
 * whose graph has top-level await joins `ReevaluateState.awaitingExternals`).
 */
export type FirstLoad = (path: string) => void

/**
 * The externals the registry that links inlines at their edges for a reason of its own, which the
 * worker-wide records can't see (`resetReachesExternals` after a reset or in an isolated layer,
 * D262), passed to `linkAsync` and `preloadAsync`; `undefined` when there are none. Each is
 * linked as its edge will take it (`linkInlinedExternal`), never preloaded natively.
 */
export type InlinedHere = (path: string) => boolean

/**
 * One dep of `record` at link time: its target, with a user module transformed (and queued on
 * `stack`) or, when it doesn't transform, recorded `failed`. A mocked module is never evaluated,
 * so its transform error only matters if the edge decides on the real module.
 */
function linkDep(
  state: Records,
  record: ModuleRecord,
  specifier: string,
  stack: ModuleRecord[],
): Target {
  let target: Target = resolveOrMissing(
    state,
    specifier,
    record.path,
    record.format === 'cjs' ? 'require' : 'import',
  )
  if (target.kind === 'user') target = queueUser(state, stack, target.id)
  setResolved(state, record, specifier, target)
  return target
}

/**
 * Queues the record of the user module `id` on `stack` and answers its `user` target, or, when it
 * doesn't transform, the `failed` target that stands for it. The one place the `failed` shape is
 * made at link time.
 */
function queueUser(state: Records, stack: ModuleRecord[], id: ModuleId): Target {
  try {
    stack.push(recordFor(state, id, false))
  } catch (error) {
    return { kind: 'failed', id, error }
  }
  return { kind: 'user', id }
}

/**
 * Links a module's static subgraph (Track 2 R1 step 2): resolve every dep, transform user modules,
 * and preload externals the ESM code imports. A dep that doesn't resolve is recorded `missing`, one
 * that doesn't transform `failed`; each fails only when its edge runs. Late deps are not linked:
 * the mocks register first.
 */
export async function linkAsync(
  state: Records,
  root: ModuleRecord,
  firstLoad: FirstLoad | undefined,
  inlinedHere: InlinedHere | undefined,
): Promise<void> {
  const host = state.host
  const stack = [root]
  // Under `inlinedHere` a module linked before (by an earlier load, when its externals were
  // shared) still has each static edge to an external now inlined linked as the edge will take it.
  const relinked = inlinedHere === undefined ? null : new Set<ModuleRecord>()
  while (stack.length > 0) {
    const record = stack.pop()
    if (record === undefined) continue
    if (record.linked) {
      if (relinked !== null && inlinedHere !== undefined && !relinked.has(record)) {
        relinked.add(record)
        await relinkInlined(state, record, stack, firstLoad, inlinedHere)
      }
      continue
    }
    relinked?.add(record)
    record.linked = true
    if (host !== null) {
      await linkHosted(state, host, record, stack, firstLoad, inlinedHere)
      continue
    }
    for (const specifier of record.deps) {
      const target = linkDep(state, record, specifier, stack)
      if (record.format === 'esm') await preloadAsync(state, target, firstLoad, inlinedHere)
      dirtyIfAwaiting(state, record, target)
    }
  }
  markAsyncGraphs(state)
}

/**
 * `linkAsync`'s step for a record linked before: its user deps go on `stack`, and an ES module's
 * edge to an external `inlinedHere` takes is linked as that edge will take it, so a graph that
 * awaits behind it marks this module (`dirtyIfAwaiting`). Only the static deps, as the first link
 * walked them: an edge a run-time `require` resolved since (cached in `resolved`, never walked
 * here) may name a file a mock answered and a test deleted, or one that never transformed, and
 * fails, if it does, when it runs again. A dep with no target yet is skipped: `linkAsync` marks a
 * record linked before its loop, so a `preloadAsync` failure partway leaves later deps
 * unresolved. A static dep that can't be built is recorded `failed`, as `linkDep` records it, and
 * tried again at every later link, so a file fixed since (its record dropped, none ever made)
 * links as soon as it builds.
 */
async function relinkInlined(
  state: Records,
  record: ModuleRecord,
  stack: ModuleRecord[],
  firstLoad: FirstLoad | undefined,
  inlinedHere: InlinedHere,
): Promise<void> {
  for (const specifier of record.deps) {
    const target = record.resolved.get(specifier)
    if (target === undefined) continue
    if (target.kind === 'user' || target.kind === 'failed') {
      const next = queueUser(state, stack, target.id)
      if (next.kind === 'failed' || target.kind === 'failed')
        setResolved(state, record, specifier, next)
    } else if (record.format === 'esm' && target.kind === 'external' && inlinedHere(target.path)) {
      await linkInlinedExternal(state, target.path, firstLoad, inlinedHere)
      dirtyIfAwaiting(state, record, target)
    }
  }
}

/**
 * `linkAsync`'s step for one record under a module host: each edge of an ES module asks the host
 * first, and so do its late deps (D38), so a mock registered before they load resolves as their
 * edges will. A failure leaves the record unlinked, so the next file asks again and meets the
 * same error rather than an edge that was never resolved.
 */
async function linkHosted(
  state: Records,
  host: HostState,
  record: ModuleRecord,
  stack: ModuleRecord[],
  firstLoad: FirstLoad | undefined,
  inlinedHere: InlinedHere | undefined,
): Promise<void> {
  const esm = record.format === 'esm'
  try {
    for (const specifier of record.deps) {
      if (esm) await prepareHosted(state, host, specifier, record.path)
      const target = linkDep(state, record, specifier, stack)
      if (esm) await preloadAsync(state, target, firstLoad, inlinedHere)
      dirtyIfAwaiting(state, record, target)
    }
    if (esm)
      for (const specifier of record.lateDeps)
        await prepareHosted(state, host, specifier, record.path)
  } catch (error) {
    record.linked = false
    throw error
  }
}

export function linkSync(state: Records, root: ModuleRecord): void {
  const stack = [root]
  while (stack.length > 0) {
    const record = stack.pop()
    if (record === undefined || record.linked) continue
    record.linked = true
    for (const specifier of record.deps) linkDep(state, record, specifier, stack)
  }
  markAsyncGraphs(state)
}

/**
 * Sets `specifier`'s target on `record`. The only writer of `resolved`, so it can keep the
 * importers index and mark `record` for `markAsyncGraphs`.
 */
export function setResolved(
  state: Records,
  record: ModuleRecord,
  specifier: string,
  target: Target,
): void {
  record.resolved.set(specifier, target)
  dirtyIfAwaiting(state, record, target)
  if (target.kind !== 'user') return
  let importers = state.importers.get(target.id)
  if (importers === undefined) {
    importers = new Set()
    state.importers.set(target.id, importers)
  }
  importers.add(record)
  state.graphsDirty.add(record)
}

/**
 * Marks every module whose static subgraph has top-level await (`asyncGraph`) or late deps
 * (`lateGraph`), to a fixed point over cycles.
 *
 * Incremental: only the records whose inputs changed since the last run (`Records.graphsDirty`: a
 * `user` target written to `resolved`, which every link of a dep goes through, and the importers of
 * a module whose record was made) are looked at, and a record that gains a
 * flag puts its importers (`Records.importers`) on the worklist, so a run costs the edges around
 * what changed, not every record in the worker. The result is the one a scan of every record to a
 * fixed point gives: the flags only ever go from `false` to `true`, a linked record takes a flag
 * when a `user` target's live record has it, and a record whose inputs did not change already
 * satisfies that from the last run. A record that is no longer the live one for its id is never
 * looked at: `dropRecords` takes it out of the dirty set and the importers index.
 */
function markAsyncGraphs(state: Records): void {
  // The dirty set is the worklist: a record is taken out as it is looked at, and an importer put
  // back in is looked at again (a `Set` visits what is added while it is iterated). It is empty at
  // the end.
  const work = state.graphsDirty
  for (const record of work) {
    work.delete(record)
    if (!record.linked || (record.asyncGraph && record.lateGraph)) continue
    let changed = false
    for (const target of record.resolved.values()) {
      // An external whose graph awaits makes this one's await, as in Node (`awaitingExternals`).
      // Limit: a file that mocks it still counts the edge, as it does a mocked user module whose
      // graph awaits: the flags are the worker's, the mocks each file's (NOTES.md).
      if (
        target.kind === 'external' &&
        !record.asyncGraph &&
        record.format === 'esm' &&
        state.reevaluate.awaitingExternals.has(target.path)
      ) {
        record.asyncGraph = true
        changed = true
      }
      // A `missing` or `failed` target has no record: it adds nothing to the graph.
      const dep = target.kind === 'user' ? state.records.get(target.id) : undefined
      if (dep === undefined) continue
      if (dep.asyncGraph && !record.asyncGraph) {
        record.asyncGraph = true
        changed = true
      }
      if (dep.lateGraph && !record.lateGraph) {
        record.lateGraph = true
        changed = true
      }
    }
    if (changed) {
      const importers = state.importers.get(record.id)
      if (importers !== undefined) for (const importer of importers) work.add(importer)
    }
  }
}

/** The scope bindings `record`'s source names, found once. */
export function scopeOf(state: Records, record: ModuleRecord): readonly string[] {
  if (record.scope !== null) return record.scope
  const names = record.format === 'esm' ? state.scopeNames.esm : state.scopeNames.cjs
  record.scope =
    record.format === 'json'
      ? []
      : names.filter((name) => state.scopePatterns.get(name)?.test(record.source) === true)
  return record.scope
}

/**
 * A record's wrapper function for one evaluation in `mode`. The script is compiled once per worker
 * and mode (`wrapperScript`). `fresh` (an evaluation in a registry of one file) runs it again for a
 * new function; otherwise (a registry shared across files, which evaluates a module once) the
 * function of its first run is called again.
 *
 * Why fresh: V8 keeps a function's feedback (its inline caches, and the optimized code built on
 * them) in a cell its closure shares with every closure the same enclosing function object made. A
 * module evaluated in every file through one wrapper function would give every file's copy of its
 * functions one feedback vector, and each file's new classes (new hidden classes) would add maps to
 * the same inline caches until they went megamorphic. A new run of the script makes a new wrapper
 * with feedback of its own, as Jest's compile of each module for every test file does, at the cost
 * of one script run and of each file's copy warming up again, as it does in Jest
 * (`pnpm bench:loader megamorphic` shows what the shared feedback cost).
 */
export function compile(
  state: Records,
  record: ModuleRecord,
  mode: 'sync' | 'async',
  fresh: boolean,
  run: WrapperRunner,
): Compiled {
  const wrapper = wrapperScript(state, record, mode)
  if (fresh) return runWrapper(wrapper.script, record, run)
  wrapper.shared ??= runWrapper(wrapper.script, record, run)
  return wrapper.shared
}

/** One run of a wrapper script, by the registry's runner (`internal/realm.ts`): a new function. */
function runWrapper(script: Script, record: ModuleRecord, run: WrapperRunner): Compiled {
  const compiled: unknown = run(script)
  if (typeof compiled !== 'function')
    throw new Error(`the wrapper for ${record.path} is not a function`)
  return compiled as Compiled
}

/**
 * Compiles a record's wrapper script once per worker and mode (filename = the real path, for
 * stacks and coverage), and reports it to the compile listeners then, once. `sync` strips the
 * `await` from the import calls, which only the sync path may do; `async` keeps them. A module
 * with scope bindings gets an outer function taking them, so a module's own `const require = …`
 * shadows the binding instead of clashing with a parameter.
 */
function wrapperScript(
  state: Records,
  record: ModuleRecord,
  mode: 'sync' | 'async',
): WrapperScript {
  const cached = mode === 'sync' ? record.compiledSync : record.compiledAsync
  if (cached !== null) return cached
  const scope = scopeOf(state, record)
  // A hashbang is legal only at the start of a script or module, and the wrapper puts the body
  // inside a function, so it becomes a line comment of the same length: columns and the map hold.
  let body = blankHashbang(record.source)
  let inner: string
  let head = ''
  if (record.format === 'esm') {
    if (mode === 'sync') {
      // Spaces in place of the `await`, not a removal: every column, and so every V8 coverage
      // offset, is the same in both modes (B23b, T2.9).
      body = body
        .replaceAll('await __vite_ssr_import__(', '      __vite_ssr_import__(')
        .replaceAll(`await ${LATE_IMPORT}(`, `      ${LATE_IMPORT}(`)
    }
    head = "'use strict';"
    inner = `${mode === 'async' ? 'async ' : '      '}function (${ESM_PARAMS}) {`
  } else {
    inner = `function (${CJS_PARAMS}${record.dynamicImport ? `, ${DYNAMIC_IMPORT}` : ''}) {`
  }
  // A script V8's coverage leaves out opens with the marker, a function expression the comma drops.
  const marker =
    state.options.uncountedScripts === true ? `function ${UNCOUNTED_SCRIPT_MARKER}() {}, ` : ''
  const prefix =
    scope.length === 0
      ? `${head}(${marker}${inner}`
      : `${head}(${marker}function (${scope.join(', ')}) { return ${inner}`
  const suffix = scope.length === 0 ? '\n})' : '\n}})'
  // The wrapper opens on the body's first line; the offset takes it back out of that line's
  // columns, so every frame is a position in the body, which is what the record's map reads.
  const code = `${prefix}${body}${suffix}`
  // The id, not the file: two URLs of one file are two scripts, each with its own coverage and map.
  // Only a module that may compile an `import()` at run time gets the import callback: a script
  // compiled with one loses V8's in-process compilation cache, which the loader bench showed.
  const dynamicImports =
    state.dynamicImports !== null && compilesImport(record.source) ? state.dynamicImports : null
  const options = {
    filename: record.id,
    columnOffset: -prefix.length,
    ...(dynamicImports === null ? {} : { importModuleDynamically: dynamicImports.callback }),
  }
  // With a code cache, from V8's data for exactly this text when an earlier worker left it (the
  // key is a hash of the text, the filename and the offset; the callback is no part of the data).
  const script =
    state.codeCache === null ? new Script(code, options) : state.codeCache.compile(code, options)
  dynamicImports?.scripts.set(script, record.path)
  const wrapper: WrapperScript = { script, shared: null }
  if (mode === 'sync') record.compiledSync = wrapper
  else record.compiledAsync = wrapper
  record.wrapperLength = prefix.length
  if (record.builtIn) return wrapper
  for (const listener of state.listeners) {
    listener({
      id: record.id,
      scriptUrl: record.id,
      wrapperColumnOffset: prefix.length,
      get map() {
        return record.map
      },
      thirdParty: record.thirdParty,
      transformKey: record.transformKey,
    })
  }
  return wrapper
}

/**
 * Forgets the records of these modules (absolute paths), so the next load reads and compiles them
 * again. Watch mode's stale modules (B23c). A path with no record is skipped. The flags of the
 * records that pointed at one stay (they only ever rise, as before); the record made next marks its
 * importers for `markAsyncGraphs`.
 */
export function dropRecords(state: Records, paths: readonly string[]): void {
  state.options.transformer.forget?.(paths)
  if (state.host !== null) forgetHosted(state, state.host, paths)
  for (const path of paths) {
    const id = toModuleId(path)
    const record = state.records.get(id)
    if (record === undefined) continue
    state.records.delete(id)
    // As an importer it is gone; its own importers keep their entry, for the record made next.
    for (const target of record.resolved.values()) {
      if (target.kind === 'user') state.importers.get(target.id)?.delete(record)
    }
    state.graphsDirty.delete(record)
  }
}

/**
 * What the module host answered about these modules, forgotten with their records (watch mode): the
 * next import asks its hooks again, and every module that reaches one is linked again, so the
 * async path (which alone asks the host) meets the edge.
 */
function forgetHosted(state: Records, host: HostState, paths: readonly string[]): void {
  const ids = new Set<ModuleId>()
  for (const path of paths) {
    const id = toModuleId(path)
    ids.add(id)
    host.asked.delete(id)
    host.sources.delete(id)
    host.hosted.delete(id)
    host.targets.delete(path)
  }
  for (const byImporter of host.targets.values()) {
    for (const [specifier, target] of byImporter) {
      if (target?.kind === 'user' && ids.has(target.id)) byImporter.delete(specifier)
    }
  }
  const work = [...ids]
  for (let id = work.pop(); id !== undefined; id = work.pop()) {
    for (const importer of state.importers.get(id) ?? []) {
      if (!importer.linked) continue
      importer.linked = false
      work.push(importer.id)
    }
  }
}
