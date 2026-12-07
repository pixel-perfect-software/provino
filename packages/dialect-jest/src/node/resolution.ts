// How the Jest config reader finds the modules a config names, as `jest-config` 30.5.2 does:
// `Resolver.findNodeModule` (`jest-resolve` `resolver.ts` L131-L172: `unrs-resolver`, a fork of
// oxc-resolver, with conditions `require`, `node`, `default`, extensions `.js .json .node` unless
// given, real paths, or the project's custom `resolver` module), and `require.resolve` from
// jest-config's own install for the packages Jest ships (`babel-jest`, `jest-environment-node`,
// `jest-circus/runner`, `jest-runner`, `@jest/test-sequencer`). Ours resolves through
// `@provino/resolver` (oxc-resolver) with the same options.
import { isBuiltin } from 'node:module'
import { join } from 'node:path'
import { createResolver } from '@provino/resolver'
import type { Resolver } from '@provino/types'
import { type JestRequireResolve, projectJestRequireResolve } from '../jest-require.ts'
import { JestConfigError, messageOf } from './errors.ts'
import { requireOrImportModule } from './load.ts'
import { tryRealpath } from './paths.ts'

export { type JestRequireResolve, projectJestRequireResolve }

/** What Jest passes a custom resolver (`jest-resolve` `defaultResolver.ts` L22-L50). */
interface JestResolverCallOptions {
  readonly basedir: string
  readonly conditions?: readonly string[] | undefined
  readonly extensions?: readonly string[] | undefined
  readonly moduleDirectory?: readonly string[] | undefined
  readonly paths?: readonly string[] | undefined
  readonly rootDir?: string | undefined
  readonly defaultResolver: (path: string, options: JestResolverCallOptions) => string
  readonly defaultAsyncResolver: (path: string, options: JestResolverCallOptions) => Promise<string>
}

type SyncResolver = (path: string, options: JestResolverCallOptions) => unknown

/**
 * `findNodeModule`'s options.
 * @public
 */
export interface FindNodeModuleOptions {
  readonly basedir: string
  readonly extensions?: readonly string[] | undefined
  /** The project's custom `resolver` module (absolute), preloaded. */
  readonly resolver?: string | null | undefined
}

/**
 * Module resolution as `jest-config` sees it.
 * @public
 */
export interface JestResolution {
  /** `Resolver.findNodeModule`: the resolved path, or `null` on a miss. */
  findNodeModule(path: string, options: FindNodeModuleOptions): string | null
  /**
   * `require.resolve` from jest-config's own install: where Jest's built-in packages come from.
   * `undefined` when no Jest install is known or it can't resolve the name.
   */
  requireResolve(specifier: string): string | undefined
  /** `preloadResolver`: loads a custom resolver module before resolution uses it. */
  preloadResolver(path: string): Promise<void>
}

const DEFAULT_EXTENSIONS: readonly string[] = ['.js', '.json', '.node']
/** Neutralises `@provino/resolver`'s `.js` → `.ts` aliasing, which Jest's resolver doesn't do. */
export const NO_EXTENSION_ALIAS: Readonly<Record<string, readonly string[]>> = {
  '.js': ['.js'],
  '.mjs': ['.mjs'],
  '.cjs': ['.cjs'],
}

type LoadedResolver = SyncResolver | { readonly sync?: unknown }

/** `asResolver` (L1065-L1082). */
function asResolver(loaded: unknown): LoadedResolver | null {
  if (typeof loaded === 'function') return loaded as SyncResolver
  if (typeof loaded === 'object' && loaded !== null) {
    if (Reflect.get(loaded, 'sync') != null || Reflect.get(loaded, 'async') != null) {
      return loaded as { readonly sync?: unknown }
    }
  }
  return null
}

/** `toResolver` (L1084-L1113): the module itself, else an ES module's `default`. */
function toResolver(path: string, loaded: unknown): LoadedResolver {
  if (loaded == null) {
    throw new JestConfigError(
      'JEST_CONFIG_LOAD_FAILED',
      `Resolver located at ${path} does not export anything`,
    )
  }
  const resolver =
    asResolver(loaded) ??
    (typeof loaded === 'object' ? asResolver(Reflect.get(loaded, 'default')) : null)
  if (resolver === null) {
    throw new JestConfigError(
      'JEST_CONFIG_LOAD_FAILED',
      `Resolver located at ${path} does not export a function or an object with "sync" and "async" props`,
    )
  }
  return resolver
}

/**
 * The custom resolvers this process has loaded, by real path: jest-resolve's module-level
 * `preloadedResolvers` (L1126-L1137), so the projects of a run that name one resolver share one
 * load, as in Jest, under any spelling of its path. It holds the load itself, so projects read at
 * once wait for the same one. A load that fails is dropped, and the next preload tries again.
 */
const preloadedResolvers = new Map<string, Promise<LoadedResolver>>()

/**
 * `preloadResolver` (L1126-L1137): jest-util's `requireOrImportModule(path, false)`, then
 * `toResolver`. What the module threw is the `JEST_CONFIG_RESOLVER_LOAD_FAILED` error's `cause`.
 */
function preloadedResolver(path: string): Promise<LoadedResolver> {
  const key = tryRealpath(path)
  let loading = preloadedResolvers.get(key)
  if (loading === undefined) {
    loading = requireOrImportModule(path, { interop: false }).then(
      (loaded) => toResolver(path, loaded),
      (error: unknown) => {
        // The message carries the first line of what the module threw, for a consumer that prints
        // only the message; `provino jest` prints the `cause`'s stack, as jest-cli does.
        const [first = ''] = messageOf(error).split('\n')
        throw new JestConfigError(
          'JEST_CONFIG_RESOLVER_LOAD_FAILED',
          `can't load the resolver "${path}"${first === '' ? '' : `: ${first}`}`,
          { cause: error },
        )
      },
    )
    const settled = loading
    preloadedResolvers.set(key, settled)
    settled.catch(() => {
      if (preloadedResolvers.get(key) === settled) preloadedResolvers.delete(key)
    })
  }
  return loading
}

/**
 * Builds the resolution a normalize run uses. `requireResolve` is where Jest's built-in packages
 * come from (see `JestRequireResolve`).
 * @public
 */
export function createJestResolution(
  requireResolve: JestRequireResolve,
  nodePaths: readonly string[] = [],
): JestResolution {
  const resolvers = new Map<string, Resolver>()
  const custom = new Map<string, LoadedResolver>()

  const resolverFor = (extensions: readonly string[], moduleDirectories?: readonly string[]) => {
    const key = JSON.stringify([extensions, moduleDirectories ?? null])
    let resolver = resolvers.get(key)
    if (resolver === undefined) {
      resolver = createResolver({
        root: '/',
        mappers: [],
        extensions,
        extensionAlias: NO_EXTENSION_ALIAS,
        tsconfig: false,
        ...(moduleDirectories === undefined ? {} : { moduleDirectories }),
      })
      resolvers.set(key, resolver)
    }
    return resolver
  }

  /** `baseResolver` (`defaultResolver.ts` L126-L248) for one request. */
  const base = (
    path: string,
    basedir: string,
    extensions: readonly string[] | undefined,
    conditions: readonly string[] | undefined,
    moduleDirectories: readonly string[] | undefined,
    paths: readonly string[] | undefined,
  ): string | null => {
    if (isBuiltin(path)) return path
    const context = {
      importer: join(basedir, '__provino_jest_config__.js'),
      kind: 'require',
      // `kind: 'require'` adds `require`, so the default is Jest's `require`, `node`, `default`.
      conditions: conditions ?? ['node', 'default'],
    } as const
    const exts = extensions ?? DEFAULT_EXTENSIONS
    const result = resolverFor(exts, moduleDirectories).resolve(path, context)
    if (result.type === 'file') return result.path
    if (result.type === 'builtin') return path
    // `resolveWithPathsFallback` (L208-L237): `require.paths` semantics. Nothing resolved in the
    // module directories, so retry once with the caller's paths as the module directories, less any
    // already among them.
    if (paths === undefined || paths.length === 0) return null
    const fallback = paths.filter((entry) => !(moduleDirectories ?? []).includes(entry))
    if (fallback.length === 0) return null
    const retried = resolverFor(exts, fallback).resolve(path, context)
    if (retried.type === 'file') return retried.path
    if (retried.type === 'builtin') return path
    return null
  }

  const defaultResolver = (path: string, options: JestResolverCallOptions): string => {
    const found = base(
      path,
      options.basedir,
      options.extensions,
      options.conditions,
      options.moduleDirectory,
      options.paths,
    )
    if (found === null) throw new Error(`Cannot find module '${path}' from '${options.basedir}'`)
    return found
  }

  return {
    findNodeModule(path, options) {
      const loaded = options.resolver == null ? undefined : custom.get(options.resolver)
      let resolve: SyncResolver | undefined
      if (typeof loaded === 'function') resolve = loaded
      else if (loaded !== undefined && typeof loaded.sync === 'function') {
        resolve = loaded.sync as SyncResolver
      }
      if (resolve === undefined) {
        return base(path, options.basedir, options.extensions, undefined, undefined, nodePaths)
      }
      try {
        const found = resolve(path, {
          basedir: options.basedir,
          conditions: undefined,
          defaultAsyncResolver: async (request, callOptions) =>
            defaultResolver(request, callOptions),
          defaultResolver,
          extensions: options.extensions,
          moduleDirectory: undefined,
          // `findNodeModule` (L131-L172): `NODE_PATH` is every resolver's `paths`. The config-time
          // callers (`jest-config` `utils.ts`) pass no `rootDir`, so it stays undefined, as in Jest.
          paths: nodePaths.length === 0 ? undefined : nodePaths,
          rootDir: undefined,
        })
        return typeof found === 'string' ? found : null
      } catch {
        return null
      }
    },
    requireResolve,
    async preloadResolver(path) {
      if (!custom.has(path)) custom.set(path, await preloadedResolver(path))
    },
  }
}
