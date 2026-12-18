// The worker's loader from clone-safe settings. The worker entry may not import the resolver or the
// transform pipeline (the package manifest), so the loader builds them: resolver and pipeline from
// the project's `SerializedLoaderConfig`, then `createLoader` with the runner engine.
import { statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createBehaviourLoader } from '@provino/policy'
import { createNameMapper, createResolver } from '@provino/resolver'
import {
  createJestHost,
  createPipeline,
  createRemoteJestHost,
  lockfileHash,
  type PipelineOptions,
} from '@provino/transform'
import { type CacheMode, cacheModeFor } from '@provino/transform/v8cache'
import type {
  CoverageInstrumenter,
  JestCustomResolver,
  Loader,
  ModuleHost,
  ModuleHostFactory,
  ModuleMapper,
  ModuleMapperFactory,
  ModulePolicy,
  ModuleRef,
  Pipeline,
  Resolver,
  SerializedLoaderConfig,
  TransformServiceClient,
} from '@provino/types'
import { LoaderError } from './errors.ts'
import { initLexer } from './graph/index.ts'
import { divergingConditions } from './internal/inline.ts'
import {
  inRunnerRealm,
  inRunnerRealmLoad,
  outsideTestRealm,
  outsideTestRealmLoad,
} from './internal/outer-realm.ts'
import { rootImporter } from './internal/records.ts'
import { createLoader } from './loader.ts'
import { reevaluatesExternals } from './reevaluation.ts'

/** The extensions Node's own resolution tries for a package's `main` (`unmappedResolver`). */
const NODE_EXTENSIONS: readonly string[] = ['.js', '.json', '.node']

/**
 * The config's `tsconfig` for the resolver and the pipeline: `'auto'` and `false` pass through, and
 * any other string is the path of the tsconfig file, read against `root` (not the process cwd) and
 * required to exist. (`'auto'` is a string too, so a bare `typeof` check would take it for a file.)
 */
function tsconfigFor(
  root: string,
  tsconfig: SerializedLoaderConfig['tsconfig'],
): 'auto' | false | string {
  if (tsconfig === 'auto' || tsconfig === false) return tsconfig
  const file = resolve(root, tsconfig)
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new LoaderError(
      'LOADER_TSCONFIG_NOT_FOUND',
      `loader.tsconfig ${JSON.stringify(tsconfig)} is not a file: ${file} (a relative path is read against ${root})`,
    )
  }
  return file
}

/** Whether a mapper factory's result is a `ModuleMapper`: a string `id` and a `map` function. */
function isModuleMapper(value: unknown): value is ModuleMapper {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'id') === 'string' &&
    typeof Reflect.get(value, 'map') === 'function'
  )
}

/**
 * Calls the mapper factory loaded for `loader.mappers[index]`. A factory that throws, or returns
 * anything but a mapper, is a coded error naming the entry instead of a crash in the resolver.
 */
function buildMapper(
  factory: ModuleMapperFactory,
  options: Parameters<ModuleMapperFactory>[0],
  index: number,
): ModuleMapper {
  const entry = `loader.mappers[${index}]`
  let mapper: unknown
  try {
    mapper = factory(options)
  } catch (cause) {
    throw new LoaderError('LOADER_INVALID_MAPPER', `${entry}: the mapper factory threw`, { cause })
  }
  if (!isModuleMapper(mapper)) {
    throw new LoaderError(
      'LOADER_INVALID_MAPPER',
      `${entry}: the mapper factory must return an object with a string id and a map function`,
    )
  }
  return mapper
}

/**
 * What Jest accepts as a loaded resolver (jest-resolve `asResolver`): a function, or an object
 * with a `sync` or an `async` member.
 */
function asCustomResolver(loaded: unknown): JestCustomResolver | null {
  if (typeof loaded === 'function') return loaded as JestCustomResolver
  if (
    typeof loaded === 'object' &&
    loaded !== null &&
    (Reflect.get(loaded, 'sync') != null || Reflect.get(loaded, 'async') != null)
  ) {
    return loaded as JestCustomResolver
  }
  return null
}

/**
 * Loads a Jest `resolver` module by ref as jest-resolve's `toResolver` does: the module itself
 * when it is a function or has `sync`/`async` (an ES module's named exports), else its export
 * named by the ref (`default`). A resolver with only `async` is kept: the resolver calls its
 * `sync` side only, so it falls back to the default resolution, as Jest's sync lookup does.
 */
async function loadCustomResolver(ref: ModuleRef): Promise<JestCustomResolver> {
  let namespace: unknown
  try {
    namespace = await import(isAbsolute(ref.module) ? pathToFileURL(ref.module).href : ref.module)
  } catch (cause) {
    throw new LoaderError(
      'LOADER_INVALID_MAPPER',
      `loader.resolver: can't import "${ref.module}"`,
      {
        cause,
      },
    )
  }
  const found =
    asCustomResolver(namespace) ??
    (typeof namespace === 'object' && namespace !== null
      ? asCustomResolver(Reflect.get(namespace, ref.export))
      : null)
  if (found === null) {
    throw new LoaderError(
      'LOADER_INVALID_MAPPER',
      `loader.resolver: the module must export a function or an object with sync/async`,
    )
  }
  return found
}

/**
 * The project's module host, made once per worker from its factory's ref (a Vite project's plugins,
 * which can't cross a thread: the factory imports the project's config again). A factory that
 * fails to load or throws is `LOADER_MODULE_HOST_FAILED`, which fails every file of the worker.
 */
async function loadModuleHost(
  behaviours: ReturnType<typeof createBehaviourLoader>,
  root: string,
  config: NonNullable<SerializedLoaderConfig['moduleHost']>,
  resolver: Resolver,
  conditions: readonly string[],
): Promise<ModuleHost> {
  let host: unknown
  try {
    const factory = (await behaviours.load(config.factory)) as ModuleHostFactory
    host = await factory({
      root,
      options: config.options,
      resolve: (specifier, importer) => {
        const found = resolver.resolve(specifier, {
          importer: importer ?? rootImporter(root),
          kind: 'import',
          conditions,
        })
        return found.type === 'file' ? found.path : null
      },
    })
  } catch (cause) {
    throw new LoaderError(
      'LOADER_MODULE_HOST_FAILED',
      `loader.moduleHost: the module host from ${config.factory.module} could not be made: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    )
  }
  for (const hook of ['resolveId', 'load', 'transform'] as const) {
    if (
      typeof host !== 'object' ||
      host === null ||
      typeof Reflect.get(host, hook) !== 'function'
    ) {
      throw new LoaderError(
        'LOADER_MODULE_HOST_FAILED',
        `loader.moduleHost: the module host from ${config.factory.module} has no ${hook} function`,
      )
    }
  }
  return host as ModuleHost
}

/**
 * Coverage for a project's loader (B23b): the Istanbul instrumenter its pipeline calls on a file
 * requested with `instrument: true`, and which files those are.
 * @public
 */
export interface ProjectCoverage {
  readonly instrumenter: CoverageInstrumenter
  /** Whether the user module at this absolute path is instrumented (`createCoverageFilter`). */
  readonly shouldInstrument: (path: string) => boolean
}

/**
 * The transform service a worker's loader reads its Jest transformers' output through, in place of
 * loading and calling them itself.
 * @public
 */
export interface ProjectTransformClient {
  /** Asks the service. A real one blocks until the reply: a `require` is synchronous. */
  readonly client: TransformServiceClient
  /**
   * Where the service puts what it made when the project has no transform cache (`cacheDir`); with
   * neither, there is nowhere to read from and the loader transforms itself.
   */
  readonly hostedDir?: string
  /** Called once, with the reason, when the service is gone and the loader has taken over. */
  readonly onUnavailable?: (reason: string) => void
  /**
   * Set for a worker that is a process of its own: once a rule's requests have waited this many
   * milliseconds on the service in all, the worker loads that rule's transformer itself for the
   * rest of the run. Left out, the worker never does.
   */
  readonly queueBudgetMs?: number
}

/**
 * Options for `createProjectLoader`.
 * @public
 */
export interface ProjectLoaderOptions {
  /** Reads Jest transformers' output through a transform service (a project with transform rules). */
  readonly transformClient?: ProjectTransformClient | undefined
  readonly coverage?: ProjectCoverage
  /**
   * Whether the wrapper scripts use V8's code cache in `config.cacheDir` (`LoaderOptions.codeCache`,
   * B23e). Default `'off'`. The worker passes `'on'` unless its project collects coverage (T3.7's
   * rule, `cacheModeFor`: V8 reports no block ranges for a function restored from a code cache);
   * `coverage` here turns it off whatever this says, and so does a config with no `cacheDir`
   * (`--no-cache`).
   */
  readonly codeCache?: CacheMode
  /** `LoaderOptions.uncountedScripts`: V8's coverage leaves the loader's scripts out. Default `false`. */
  readonly uncountedScripts?: boolean
  /**
   * Where what this loader loads runs. `'test'` (the default: a worker's loaders, its project's and
   * its environment's) keeps what a Jest transformer writes to `Error.prepareStackTrace` and
   * `Error.stackTraceLimit` out of the tests, as Jest keeps its transformers in a realm of their
   * own. `'runner'` (the coordinator's, where a global setup runs, as in Jest's own process) leaves
   * what they write.
   */
  readonly realm?: 'test' | 'runner'
}

/**
 * Creates the worker's loader for one project. `config.mappers` are loaded by `ModuleRef` first,
 * which is why this is async. Mock hoisting follows `config.hoist` (the dialect's policy, by
 * value), and every module's wrapper declares `config.moduleScope`'s names. `config.transform`'s
 * transformers are loaded here, in the worker, from their own paths (T3.8); a file one of them
 * matches goes through it, every other file through Oxc. `config.cacheDir` turns the transform cache
 * on (T3.6): a file's record is read from it before any work and written after.
 * @public
 */
export async function createProjectLoader(
  root: string,
  config: SerializedLoaderConfig,
  policy: ModulePolicy,
  options: ProjectLoaderOptions = {},
): Promise<Loader> {
  return (await buildProjectLoader(root, config, policy, options)).loader
}

/**
 * A project's resolver as its loader builds it: the mappers loaded by ref, the name-mapping rules
 * first, the custom `resolver`, the platforms and the `tsconfig`. The transform service builds
 * the same one for its prefetch walk, so a specifier resolves there as it does in a worker.
 */
export async function buildProjectResolver(
  root: string,
  config: SerializedLoaderConfig,
  behaviours: ReturnType<typeof createBehaviourLoader> = createBehaviourLoader(),
): Promise<{
  readonly resolver: Resolver
  readonly mappers: readonly ModuleMapper[]
  readonly tsconfig: 'auto' | false | string
  /** The platforms the resolver tries, or `undefined` for a project with none. */
  readonly platforms: readonly string[] | undefined
}> {
  const tsconfig = tsconfigFor(root, config.tsconfig)
  // In config order: the first mapper to hit wins.
  const mappers: ModuleMapper[] = await Promise.all(
    config.mappers.map(async (mapper, index) =>
      buildMapper(await behaviours.load(mapper.factory), mapper.options, index),
    ),
  )
  // Name-mapping rules run before the mapper factories, as Jest's `moduleNameMapper` runs first.
  const aliases = config.aliases ?? []
  if (aliases.length > 0) {
    mappers.unshift(
      createNameMapper({
        rootDir: root,
        rules: aliases.map(({ pattern, targets }) => ({ pattern, targets })),
      }),
    )
  }
  const custom =
    config.resolver === undefined ? undefined : await loadCustomResolver(config.resolver)
  const platforms =
    config.platforms === undefined || config.platforms.length === 0 ? undefined : config.platforms
  const resolver = createResolver({
    root,
    mappers,
    extensions: config.extensions,
    ...(platforms === undefined ? {} : { platforms }),
    tsconfig: tsconfig === 'auto' || tsconfig === false ? tsconfig : { configFile: tsconfig },
    ...(config.moduleDirectories === undefined
      ? {}
      : { moduleDirectories: config.moduleDirectories }),
    ...(config.modulePaths === undefined ? {} : { modulePaths: config.modulePaths }),
    ...(config.fallbackPackages === undefined ? {} : { fallbackPackages: config.fallbackPackages }),
    ...(config.extensionAlias === undefined ? {} : { extensionAlias: config.extensionAlias }),
    ...(custom === undefined ? {} : { custom }),
  })
  return { resolver, mappers, tsconfig, platforms }
}

/**
 * The options a project's pipeline is made with. The worker's pipeline and the transform service's
 * record probe are both made from this, since the probe only answers for a worker when every option
 * that is in the pipeline's fingerprint (the instrumenter's name included) is the same.
 * @internal
 */
export function pipelineOptions(
  root: string,
  config: SerializedLoaderConfig,
  tsconfig: 'auto' | false | string,
  parts: {
    readonly transformers?: PipelineOptions['transformers'] | undefined
    readonly instrumenter?: CoverageInstrumenter | undefined
  } = {},
): PipelineOptions {
  return {
    root,
    typescript: config.typescript,
    tsconfig,
    hoist: config.hoist,
    runnerForm: true,
    ...(config.define === undefined ? {} : { define: config.define }),
    cache: config.cacheDir === undefined ? false : { dir: config.cacheDir },
    ...(config.codeIdentity === undefined ? {} : { codeIdentity: config.codeIdentity }),
    ...(parts.transformers === undefined ? {} : { transformers: parts.transformers }),
    ...(parts.instrumenter === undefined ? {} : { instrumenter: parts.instrumenter }),
  }
}

/**
 * A project's loader with the pipeline it transforms through: the coordinator transforms files the
 * tests never loaded with it, for coverage.
 */
export async function buildProjectLoader(
  root: string,
  config: SerializedLoaderConfig,
  policy: ModulePolicy,
  options: ProjectLoaderOptions,
): Promise<{
  readonly loader: Loader
  readonly pipeline: Pipeline
  readonly resolver: Resolver
}> {
  const behaviours = createBehaviourLoader()
  const { resolver, mappers, tsconfig, platforms } = await buildProjectResolver(
    root,
    config,
    behaviours,
  )
  const transform = config.transform
  const realm =
    options.realm === 'runner'
      ? { host: inRunnerRealm, load: inRunnerRealmLoad }
      : { host: outsideTestRealm, load: outsideTestRealmLoad }
  const hostedDir = config.cacheDir ?? options.transformClient?.hostedDir
  const remote = options.transformClient
  // With a service the host loads no transformer; its fallback (a service that is gone) loads one
  // through the same realm wrapper, so what the load writes to `Error` is put back as it is here.
  const transformers =
    transform === undefined || transform.rules.length === 0
      ? undefined
      : await realm.host(() =>
          remote === undefined || hostedDir === undefined
            ? createJestHost(transform, {
                wrapLoad: realm.load,
                cacheDir: config.cacheDir ?? false,
              })
            : createRemoteJestHost(transform, {
                client: remote.client,
                hostedDir,
                wrapLoad: realm.load,
                cacheDir: config.cacheDir ?? false,
                ...(remote.onUnavailable === undefined
                  ? {}
                  : { onUnavailable: remote.onUnavailable }),
                ...(remote.queueBudgetMs === undefined
                  ? {}
                  : { queueBudgetMs: remote.queueBudgetMs }),
              }),
        )
  // The lexer's WebAssembly build starts here, once per worker, where an `await` is free (B13d Gap 9).
  // The node_modules graph is walked for a mock's reach, for a served module's (`servedReach`), and
  // for an edge Node would resolve otherwise under the environment's conditions (`conditionalReach`),
  // and for an edge a name-mapping rule sends elsewhere (`mappedReach`).
  const mapsNames = policy.mappersReachShared && mappers.length > 0
  const walksGraph =
    policy.mocksReachShared ||
    mapsNames ||
    (config.scopeModules ?? []).length > 0 ||
    (reevaluatesExternals(policy) && divergingConditions(config) !== null)
  if (walksGraph) await initLexer()
  const pipeline = createPipeline(
    pipelineOptions(root, config, tsconfig, {
      transformers,
      instrumenter: options.coverage?.instrumenter,
    }),
  )
  // Node's side of an `import` edge a rule takes (`mappedReach`): no rules, Node's file lookups.
  const unmappedResolver = mapsNames
    ? createResolver({ root, mappers: [], extensions: NODE_EXTENSIONS, tsconfig: false })
    : undefined
  const moduleHost =
    config.moduleHost === undefined
      ? undefined
      : await loadModuleHost(behaviours, root, config.moduleHost, resolver, config.conditions)
  const loader = createLoader({
    root,
    // The policy's engine: Node's own import() under `native` (`internal/native.ts`).
    engine: policy.engine,
    graphCache: config.cacheDir ?? null,
    lockfileHash: walksGraph && config.cacheDir !== undefined ? lockfileHash(root) : null,
    // V8's code cache of the wrapper scripts (B23e): only where the transform cache is (never under
    // `--no-cache`), when the worker asks, and never under coverage (T3.7's one switch).
    codeCache:
      config.cacheDir !== undefined &&
      options.codeCache === 'on' &&
      cacheModeFor({ coverage: options.coverage !== undefined }) === 'on'
        ? config.cacheDir
        : null,
    resolver,
    transformer: pipeline,
    policy,
    ...(config.moduleDirectories === undefined
      ? {}
      : { moduleDirectories: config.moduleDirectories }),
    ...(options.uncountedScripts === true ? { uncountedScripts: true } : {}),
    ...(moduleHost === undefined ? {} : { moduleHost }),
    ...(options.coverage === undefined
      ? {}
      : { shouldInstrument: options.coverage.shouldInstrument }),
    conditions: config.conditions,
    ...(unmappedResolver === undefined ? {} : { unmappedResolver }),
    ...(config.esmExtensions === undefined ? {} : { esmExtensions: config.esmExtensions }),
    ...(config.transformClaims === undefined ? {} : { transformClaims: config.transformClaims }),
    ...(config.untransformedPatterns === undefined
      ? {}
      : { untransformedPatterns: config.untransformedPatterns }),
    ...(config.transformPatterns === undefined
      ? {}
      : { transformPatterns: config.transformPatterns }),
    // Node's `require` knows no platform extensions, so a claimed file whose own requires must find
    // `x.ios.js` before `x.js` goes through the resolver; a project without platforms keeps Node's
    // load of a claimed CommonJS file.
    ...(platforms === undefined ? {} : { claimedNativeLoads: false }),
    ...(config.resolver === undefined ? {} : { resolverName: config.resolver.module }),
    ...(policy.mapperMiss === null
      ? {}
      : { formatMapperMiss: await behaviours.load(policy.mapperMiss) }),
    ...(config.moduleScope.length === 0 && (config.scopeModules ?? []).length === 0
      ? {}
      : {
          moduleScope: {
            names: config.moduleScope,
            modules: config.scopeModules ?? [],
            ...(config.scopeMappable === undefined ? {} : { mappable: config.scopeMappable }),
          },
        }),
  })
  // What an earlier run learned to evaluate per file (D127), from the results cache.
  if (config.reevaluate !== undefined) loader.reevaluateExternals(config.reevaluate)
  return { loader, pipeline, resolver }
}
