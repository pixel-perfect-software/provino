// T3.2: the resolver core over oxc-resolver (Track 3 R3). Dialect mappers run first, then one
// shared-cache `ResolverFactory` clone per condition list. T3.3 adds Jest's `modulePaths` retry
// (absolute directories searched after the `node_modules` walk-up misses) and the custom
// `resolver` module, called with Jest's `(path, { basedir, ... })` shape, and the fallback to named
// package directories after a miss (Jest's haste packages).
import { createHash } from 'node:crypto'
import { builtinModules, isBuiltin } from 'node:module'
import { dirname, extname, join } from 'node:path'
import type {
  CreateResolver,
  JestResolverOptions,
  ResolveContext,
  ResolveKind,
  ResolveResult,
  Resolver,
  ResolverOptions,
} from '@provino/types'
import { type NapiResolveOptions, ResolverFactory } from 'oxc-resolver'
import { dependencyVersionOf } from './internal/package-version.ts'

/** R3's default: `.js` imports find `.ts`/`.tsx` sources first. */
const DEFAULT_EXTENSION_ALIAS: Readonly<Record<string, readonly string[]>> = {
  '.js': ['.ts', '.tsx', '.js'],
  '.mjs': ['.mts', '.mjs'],
  '.cjs': ['.cts', '.cjs'],
}

type FileFormat = Extract<ResolveResult, { type: 'file' }>['format']

const FORMATS: Readonly<Record<string, FileFormat>> = {
  module: 'esm',
  commonjs: 'cjs',
  json: 'json',
  wasm: 'wasm',
  addon: 'addon',
}

/** The condition a call kind adds. */
function kindCondition(kind: ResolveKind): string {
  return kind === 'require' ? 'require' : 'import'
}

function isNodeId(id: string): id is `node:${string}` {
  return id.startsWith('node:')
}

/** oxc-resolver's version, found as this module's own import of it is (`dependencyVersionOf`). */
function oxcResolverVersion(): string {
  return dependencyVersionOf('oxc-resolver', {
    manifest: () => import.meta.resolve('oxc-resolver/package.json'),
    main: () => import.meta.resolve('oxc-resolver'),
  })
}

/**
 * The extensions a specifier without one is tried with: each platform's, in order, then the plain
 * ones (jest-resolve 30.5's `Resolver` constructor builds the same list from `haste`).
 */
function extensionsOf(options: ResolverOptions): string[] {
  const { extensions, platforms } = options
  if (platforms === undefined || platforms.length === 0) return [...extensions]
  return [
    ...platforms.flatMap((platform) => extensions.map((extension) => `.${platform}${extension}`)),
    ...extensions,
  ]
}

function baseOptions(options: ResolverOptions, extensions: string[]): NapiResolveOptions {
  const tsconfig = options.tsconfig ?? 'auto'
  const extensionAlias: Record<string, string[]> = {}
  for (const [ext, targets] of Object.entries({
    ...DEFAULT_EXTENSION_ALIAS,
    ...options.extensionAlias,
  })) {
    extensionAlias[ext] = [...targets]
  }
  const base: NapiResolveOptions = {
    extensions,
    extensionAlias,
    builtinModules: true,
    moduleType: true,
    // Node's ESM resolution ignores NODE_PATH.
    nodePath: false,
    symlinks: options.symlinks ?? true,
    modules: [...(options.moduleDirectories ?? ['node_modules'])],
    aliasFields: options.browserField === true ? ['browser'] : [],
  }
  if (tsconfig === 'auto') base.tsconfig = 'auto'
  else if (tsconfig !== false) {
    base.tsconfig = {
      configFile: tsconfig.configFile,
      ...(tsconfig.references === undefined ? {} : { references: tsconfig.references }),
    }
  }
  if (options.mainFields !== undefined) base.mainFields = [...options.mainFields]
  if (options.roots !== undefined) base.roots = [...options.roots]
  return base
}

/** How many `lookupPaths` lists keep a resolver clone. */
const LOOKUP_FACTORY_LIMIT = 16

/**
 * Creates a resolver. Resolution order: the mappers, in order (the first hit wins), then
 * oxc-resolver with the context's conditions plus the call kind's (`require` or `import`).
 * @public
 */
export const createResolver: CreateResolver = (options) => {
  const extensions = extensionsOf(options)
  const base = baseOptions(options, extensions)
  const useResolveFile = base.tsconfig !== undefined
  const root = new ResolverFactory(base)
  // Jest's `modulePaths` are searched after the walk-up: a retry whose lookup directories add them.
  const modulePaths = options.modulePaths ?? []
  const retryBase: NapiResolveOptions | null =
    modulePaths.length === 0
      ? null
      : { ...base, modules: [...(base.modules ?? []), ...modulePaths] }
  const retryRoot = retryBase === null ? null : root.cloneWithOptions(retryBase)

  /** A lookup from a root by condition list: one clone per list, sharing the root's file-system cache. */
  function factoriesOf(from: ResolverFactory, options: NapiResolveOptions) {
    const byConditions = new Map<string, ResolverFactory>()
    return (conditions: readonly string[]): ResolverFactory => {
      const key = conditions.join('\0')
      let factory = byConditions.get(key)
      if (factory === undefined) {
        factory = from.cloneWithOptions({ ...options, conditionNames: [...conditions] })
        byConditions.set(key, factory)
      }
      return factory
    }
  }
  const factoryFor = factoriesOf(root, base)
  const retryFactoryFor =
    retryRoot === null || retryBase === null ? null : factoriesOf(retryRoot, retryBase)
  /**
   * A retry with `ResolveContext.lookupPaths` in place of `modulePaths`: one clone per list, kept
   * for the last `LOOKUP_FACTORY_LIMIT` lists used (a clone holds its own native state, and a
   * project may name any number of directories over a run).
   */
  const lookupFactories = new Map<string, ReturnType<typeof factoriesOf>>()
  function lookupFactoryFor(paths: readonly string[]): ReturnType<typeof factoriesOf> | null {
    if (paths.length === 0) return null
    const key = paths.join('\0')
    let factories = lookupFactories.get(key)
    if (factories === undefined) {
      const options = { ...base, modules: [...(base.modules ?? []), ...paths] }
      factories = factoriesOf(root.cloneWithOptions(options), options)
      if (lookupFactories.size >= LOOKUP_FACTORY_LIMIT) {
        const oldest = lookupFactories.keys().next()
        if (oldest.done !== true) lookupFactories.delete(oldest.value)
      }
    } else {
      lookupFactories.delete(key)
    }
    lookupFactories.set(key, factories)
    return factories
  }

  /**
   * The context a lookup starts from: `fromDirectory`'s stand-in file when there is one (a
   * relative specifier and the `node_modules` walk start there, and so does a tsconfig's lookup).
   */
  function lookupContext(context: ResolveContext): ResolveContext {
    const { fromDirectory } = context
    if (fromDirectory === undefined) return context
    return { ...context, importer: join(fromDirectory, '__provino_resolve__.js') }
  }

  /** The conditions a lookup runs with: the context's plus the call kind's (`require` or `import`). */
  function conditionsFor(context: ResolveContext): string[] {
    return [...new Set([...context.conditions, kindCondition(context.kind)])]
  }

  function resolveWith(
    factory: ResolverFactory,
    specifier: string,
    context: ResolveContext,
  ): ReturnType<ResolverFactory['sync']> {
    return useResolveFile
      ? factory.resolveFileSync(context.importer, specifier)
      : factory.sync(dirname(context.importer), specifier)
  }

  function resolveDirect(specifier: string, context: ResolveContext): ResolveResult {
    const conditions = conditionsFor(context)
    const from = lookupContext(context)
    let result = resolveWith(factoryFor(conditions), specifier, from)
    if (result.path === undefined && result.builtin === undefined) {
      // The retry's clone is made only once the walk up has missed.
      const retry =
        context.lookupPaths === undefined ? retryFactoryFor : lookupFactoryFor(context.lookupPaths)
      if (retry !== null) result = resolveWith(retry(conditions), specifier, from)
    }
    if (result.builtin !== undefined && isNodeId(result.builtin.resolved)) {
      return { type: 'builtin', id: result.builtin.resolved }
    }
    if (result.path !== undefined) {
      const moduleType: string | undefined = result.moduleType
      return {
        type: 'file',
        path: result.path,
        format: (moduleType === undefined ? undefined : FORMATS[moduleType]) ?? 'unknown',
        packageJson: result.packageJsonPath ?? null,
        mappedBy: null,
      }
    }
    return {
      type: 'not-found',
      specifier,
      importer: context.importer,
      tried: [],
      mappedBy: null,
    }
  }

  /** `custom` as a sync function: Jest's `toSyncResolver` (a function, or the object's `sync`). */
  const custom = options.custom
  const customSync =
    custom === undefined ? null : typeof custom === 'function' ? custom : (custom.sync ?? null)

  function fileResult(path: string): ResolveResult {
    const ext = extname(path)
    const format: FileFormat =
      ext === '.json' ? 'json' : ext === '.mjs' ? 'esm' : ext === '.cjs' ? 'cjs' : 'unknown'
    return { type: 'file', path, format, packageJson: null, mappedBy: null }
  }

  /**
   * Jest's custom `resolver`, called as `findNodeModule` calls it (`resolver.ts`): a throw is a
   * miss, a string is the answer. `defaultResolver` is our own resolution from `basedir`.
   */
  function resolveCustom(
    run: NonNullable<typeof customSync>,
    specifier: string,
    context: ResolveContext,
  ): ResolveResult {
    const conditions = conditionsFor(context)
    const defaultResolver = (path: string, callOptions: JestResolverOptions): string => {
      const result = resolveDirect(path, {
        importer: join(callOptions.basedir, '__provino_resolve__.js'),
        kind: context.kind,
        conditions: callOptions.conditions ?? conditions,
      })
      if (result.type === 'file') return result.path
      if (result.type === 'builtin') return path
      throw new Error(`Cannot find module '${path}' from '${callOptions.basedir}'`)
    }
    let found: unknown
    try {
      const paths = context.lookupPaths ?? options.modulePaths
      found = run(specifier, {
        basedir: context.fromDirectory ?? dirname(context.importer),
        conditions,
        defaultResolver,
        extensions: extensions,
        moduleDirectory: options.moduleDirectories ?? ['node_modules'],
        ...(paths === undefined ? {} : { paths }),
        rootDir: options.root,
      })
    } catch {
      found = undefined
    }
    if (typeof found !== 'string' || found === '') {
      return { type: 'not-found', specifier, importer: context.importer, tried: [], mappedBy: null }
    }
    const bare = found.startsWith('node:') ? found.slice(5) : found
    if (builtinModules.includes(bare)) return { type: 'builtin', id: `node:${bare}` }
    return fileResult(found)
  }

  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify({
        resolver: oxcResolverVersion(),
        base,
        mappers: options.mappers.map((mapper) => mapper.id),
        modulePaths,
        fallbackPackages: options.fallbackPackages ?? null,
        custom: customSync === null ? null : String(customSync),
      }),
    )
    .digest('hex')

  /** What a specifier no mapper took goes through: the project's custom `resolver`, else ours. */
  const resolveFinal =
    customSync === null
      ? resolveDirect
      : (specifier: string, context: ResolveContext): ResolveResult =>
          resolveCustom(customSync, specifier, context)

  /**
   * The package directories a miss falls back to (Jest's haste packages): `name/rest` is
   * `<directory>/rest`, resolved as a path, so the package's `exports` play no part. Only the
   * first segment is looked up, so a scoped name never matches (jest-resolve 30.5's
   * `_getHasteModulePath` splits on `/` the same way).
   */
  const fallbackPackages = new Map(Object.entries(options.fallbackPackages ?? {}))
  function resolveFallback(
    specifier: string,
    context: ResolveContext,
    missed: ResolveResult,
  ): ResolveResult {
    const parts = specifier.split('/')
    const first = parts.shift()
    const directory = first === undefined ? undefined : fallbackPackages.get(first)
    if (directory === undefined) return missed
    const result = resolveFinal(join(directory, ...parts), context)
    return result.type === 'file' ? result : missed
  }

  const resolver: Resolver = {
    resolve(specifier, context) {
      let aliased = false
      // A lookup from a given directory (`require.resolve`'s `paths`) skips the mappers.
      for (const mapper of context.fromDirectory === undefined ? options.mappers : []) {
        const hit = mapper.map(specifier, context)
        if (hit === null) continue
        aliased = true
        for (const candidate of hit.candidates) {
          // Jest resolves a stub target through the project's resolver too (`resolveStubModuleName`).
          const result = resolveFinal(candidate, context)
          if (result.type === 'file') return { ...result, mappedBy: hit.rule }
          if (result.type !== 'not-found') return result
        }
        if (hit.onMiss === 'error') {
          return {
            type: 'not-found',
            specifier,
            importer: context.importer,
            tried: [...hit.candidates],
            mappedBy: hit.rule,
            ...(hit.declared === undefined ? {} : { declared: hit.declared }),
          }
        }
        // `continue`: the first hit still wins, so later mappers are skipped.
        break
      }
      // A core module is answered before the project's resolver is asked, unless a mapper rule
      // matched its name (`isCoreModule`: `!_isAliasModule`), which sends it to the resolver.
      if (customSync !== null && !aliased && isBuiltin(specifier)) {
        return {
          type: 'builtin',
          id: `node:${specifier.startsWith('node:') ? specifier.slice(5) : specifier}`,
        }
      }
      const result = resolveFinal(specifier, context)
      return result.type === 'not-found' && fallbackPackages.size > 0
        ? resolveFallback(specifier, context, result)
        : result
    },
    invalidate() {
      // oxc-resolver can only clear its whole cache, which every clone shares.
      root.clearCache()
    },
    fingerprint,
  }
  return resolver
}
