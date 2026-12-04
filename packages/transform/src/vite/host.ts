// The Vite plugin host (T3.9, B25 Phase 4): a project's plugins' build-style hooks (`buildStart`,
// `resolveId`, `load`, `transform`) run in a worker, with a plugin context that carries what real
// plugins read (`parse`, `resolve`, `warn`, `error`, `addWatchFile`, `getCombinedSourcemap`,
// `environment`). Hooks run in Vite 8's order: `enforce` first, then each hook's `order`
// (`getSortedPluginsByHook`). The dev server's hooks (`configureServer`, `handleHotUpdate`,
// `transformIndexHtml`) are never called, as Vite's build never calls them (`@vitejs/plugin-vue`
// defines them); the context members that need the module graph or a bundle throw
// `VITE_HOOK_UNSUPPORTED` naming the plugin.
import type { ModuleHostResolution, ModuleHostSource, SourceMapV3 } from '@provino/types'
import { transformSync } from 'oxc-transform'
import { composeMaps, toSourceMapV3 } from '../internal/maps.ts'
import { parseSync } from '../internal/parse-sync.ts'
import { ViteHostError } from './errors.ts'
import { createCodeFilter, createIdFilter, type FilterTest, type HookFilter } from './filter.ts'

/** A hook: the function, or Vite's object form with a `filter` that keeps it from running. */
export type VitePluginHook<F> =
  | F
  | {
      readonly handler: F
      readonly filter?: HookFilter
      readonly order?: 'pre' | 'post' | null
    }

type AnyHook = (this: VitePluginContext, ...args: never[]) => unknown

/**
 * A Vite plugin, as far as the host reads it. Every hook is optional; the result types are
 * `unknown` because plugins return a string, an object or nothing, and the host checks them.
 * @public
 */
export interface VitePlugin {
  readonly name: string
  readonly enforce?: 'pre' | 'post'
  readonly buildStart?: VitePluginHook<AnyHook>
  readonly resolveId?: VitePluginHook<AnyHook>
  readonly load?: VitePluginHook<AnyHook>
  readonly transform?: VitePluginHook<AnyHook>
  /** Dev-server hooks: never called, as Vite's build never calls them. */
  readonly configureServer?: unknown
  readonly handleHotUpdate?: unknown
  readonly transformIndexHtml?: unknown
}

/**
 * What a hook sees as `this`.
 * @public
 */
export interface VitePluginContext {
  parse(code: string, options?: { readonly allowReturnOutsideFunction?: boolean }): unknown
  resolve(
    source: string,
    importer?: string,
    options?: { readonly skipSelf?: boolean; readonly isEntry?: boolean },
  ): Promise<{ readonly id: string; readonly external: boolean } | null>
  warn(message: string | { readonly message: string }): void
  error(message: string | { readonly message: string }): never
  addWatchFile(file: string): void
  getCombinedSourcemap(): SourceMapV3
  readonly environment: {
    readonly name: 'ssr'
    readonly mode: 'dev'
    readonly config: { readonly consumer: 'server' }
  }
  readonly meta: {
    readonly rollupVersion: string
    /** Set because Vite 8's plugin context is Rolldown's: plugins use it to pick `transformWithOxc`. */
    readonly rolldownVersion: string
    readonly watchMode: false
  }
}

/**
 * What a plugin's `resolveId` led to, in the loader's terms (`ModuleHostResolution`): a file, or a
 * module the host names by its own id (a `\0` id, a bare id, an id with a query:
 * `/a.vue?vue&type=style`), with or without a file behind it.
 * @public
 */
export type ViteResolvedId = ModuleHostResolution

/**
 * What `load` and `transform` produced (`ModuleHostSource`).
 * @public
 */
export type ViteSource = ModuleHostSource

/**
 * What the cache fingerprint holds of one plugin: its name, the version of its package when it
 * could be found, and a hash of its hooks' code.
 * @public
 */
export interface VitePluginIdentity {
  readonly name: string
  readonly version: string | null
  readonly codeHash: string
}

/**
 * Options for `createViteHost`.
 * @public
 */
export interface ViteHostOptions {
  readonly root: string
  readonly plugins: readonly VitePlugin[]
  /** `@vitejs/plugin-react` is skipped unless this is `true`: Oxc already does JSX. */
  readonly includeReact?: boolean
  readonly warn?: (message: string) => void
  /**
   * What `this.resolve` falls back to when no plugin resolves a specifier: the project's resolver,
   * where Vite has its own. Plugins like vite-tsconfig-paths map a path and ask the context to
   * finish resolving it (extensions, `index` files). Return the id, or `null`.
   */
  readonly resolve?: (
    source: string,
    importer: string | undefined,
  ) => string | null | Promise<string | null>
  /**
   * The resolved Vite config (the bridge's), which `this.environment.config` reads through with
   * `consumer: 'server'` on top: plugins call its functions (vite-plugin-svelte's `assetsInclude`).
   * Absent: `{ consumer: 'server' }` alone.
   */
  readonly config?: object
}

/**
 * The plugin host.
 * @public
 */
export interface ViteHost {
  /** Names of the plugins that run, in hook order (`pre`, normal, `post`). */
  readonly pluginNames: readonly string[]
  /** Names of the plugins left out (`@vitejs/plugin-react`'s). */
  readonly skipped: readonly string[]
  readonly watchFiles: ReadonlySet<string>
  readonly warnings: readonly string[]
  buildStart(): Promise<void>
  resolveId(source: string, importer: string | undefined): Promise<ViteResolvedId | null>
  load(id: string): Promise<ViteSource | null>
  /** `null` when no plugin changed the code. */
  transform(code: string, id: string): Promise<ViteSource | null>
}

/**
 * `@vitejs/plugin-react`'s plugins, which the host leaves out (Oxc already does JSX). The Vitest
 * reader's `REACT_PLUGIN` (`dialect-vitest/src/node/vite-plugins.ts`) is the same test: a project
 * whose only plugins match it gets no host.
 */
const REACT_PLUGIN = /^vite:react/

/** `vite:oxc`'s default `include` and `exclude` (Vite 8's `oxcPlugin`). */
const OXC_INCLUDE = /\.(m?ts|[jt]sx)$/
const OXC_EXCLUDE = /\.js$/

/** An id's file: a query (`?vue&type=style`) or fragment dropped. */
function fileOf(id: string): string {
  const at = id.search(/[?#]/)
  return at === -1 ? id : id.slice(0, at)
}

/** Whether `vite:oxc` takes `id`: its filter tested on the whole id, then on the id without its query. */
function takesTypeScript(id: string): boolean {
  const takes = (text: string): boolean => !OXC_EXCLUDE.test(text) && OXC_INCLUDE.test(text)
  return takes(id) || takes(fileOf(id))
}

/** The language `transformWithOxc` reads from the id: the whole id's extension (`lang.ts`), else the file's. */
function oxcLang(id: string): 'ts' | 'tsx' | 'js' | 'jsx' {
  const ext = (/\.\w+$/.test(id) ? id : fileOf(id)).match(/\.(\w+)$/)?.[1] ?? 'js'
  if (ext === 'mts' || ext === 'cts' || ext === 'ts') return 'ts'
  if (ext === 'tsx' || ext === 'jsx') return ext
  return 'js'
}

/** `vite:oxc`'s step for a TypeScript module: types out, JSX kept. */
function stripTypeScript(id: string, code: string): ViteSource {
  const result = transformSync(fileOf(id), code, {
    lang: oxcLang(id),
    sourcemap: true,
    jsx: 'preserve',
  })
  const first = result.errors[0]
  if (first !== undefined) {
    throw new ViteHostError('VITE_PLUGIN_FAILED', 'vite:oxc', `${id}: ${first.message}`)
  }
  return { code: result.code, map: result.map === undefined ? null : sourceMapOf(result.map) }
}

function handlerOf(hook: unknown): AnyHook | null {
  if (typeof hook === 'function') return hook as AnyHook
  if (typeof hook === 'object' && hook !== null && 'handler' in hook) {
    const handler = (hook as { readonly handler: unknown }).handler
    return typeof handler === 'function' ? (handler as AnyHook) : null
  }
  return null
}

function filterOf(hook: unknown): HookFilter | undefined {
  if (typeof hook === 'object' && hook !== null && 'filter' in hook) {
    return (hook as { readonly filter?: HookFilter }).filter
  }
  return undefined
}

function orderOf(hook: unknown): 'pre' | 'post' | null {
  if (typeof hook === 'object' && hook !== null && 'order' in hook) {
    const order = (hook as { readonly order?: unknown }).order
    return order === 'pre' || order === 'post' ? order : null
  }
  return null
}

function messageOf(value: string | { readonly message: string }): string {
  return typeof value === 'string' ? value : value.message
}

function isAbsolute(id: string): boolean {
  return id.startsWith('/') || /^[A-Za-z]:[\\/]/.test(id)
}

/**
 * The loader's view of an id a plugin returned: a `\0` id or one that is no path has no file
 * behind it; an absolute id with a query names the file before it; a plain absolute id is a file.
 * An `external: true` result is `null`: the project's resolver resolves the specifier (Vite would
 * leave it to Node), so no variant of the contract stands for it.
 */
export function classifyViteId(id: string, external: boolean): ViteResolvedId | null {
  if (external) return null
  if (id.startsWith('\0') || !isAbsolute(id)) return { type: 'virtual', id, file: false }
  if (/[?#]/.test(id)) return { type: 'virtual', id, file: true }
  return { type: 'file', path: id }
}

function sourceMapOf(value: unknown): SourceMapV3 | null {
  let map: unknown = value
  if (typeof map === 'string') {
    try {
      map = JSON.parse(map)
    } catch {
      return null
    }
  }
  if (typeof map !== 'object' || map === null) return null
  const record = map as { readonly mappings?: unknown; readonly sources?: unknown }
  if (typeof record.mappings !== 'string' || !Array.isArray(record.sources)) return null
  return toSourceMapV3(map as SourceMapV3)
}

function sourceOf(result: unknown): { code: string; map: SourceMapV3 | null } | null {
  if (typeof result === 'string') return { code: result, map: null }
  if (typeof result === 'object' && result !== null && 'code' in result) {
    const { code, map } = result as { readonly code: unknown; readonly map?: unknown }
    if (typeof code === 'string') return { code, map: sourceMapOf(map) }
  }
  return null
}

type HookName = 'buildStart' | 'resolveId' | 'load' | 'transform'

/** One plugin's handler for one hook, with its filters compiled once. */
interface HookEntry {
  readonly plugin: VitePlugin
  readonly handler: AnyHook
  readonly id: FilterTest | undefined
  readonly code: FilterTest | undefined
}

/**
 * The plugins that have `hook`, in Vite 8's `getSortedPluginsByHook` order over the plugins as
 * `enforce` ordered them: a hook with `order: 'pre'` first, `'post'` last, each in plugin order.
 */
function hookTable(ordered: readonly VitePlugin[], hook: HookName, root: string): HookEntry[] {
  const pre: HookEntry[] = []
  const normal: HookEntry[] = []
  const post: HookEntry[] = []
  for (const plugin of ordered) {
    const value = plugin[hook]
    const handler = handlerOf(value)
    if (handler === null) continue
    const filter = filterOf(value)
    const entry: HookEntry = {
      plugin,
      handler,
      id: createIdFilter(filter?.id, root),
      code: createCodeFilter(filter?.code),
    }
    const order = orderOf(value)
    ;(order === 'pre' ? pre : order === 'post' ? post : normal).push(entry)
  }
  return [...pre, ...normal, ...post]
}

/**
 * A `this.resolve` call in flight (Vite 8's `_resolveSkipCalls`): the plugin that made it is
 * skipped for the same id and importer, and every plugin of a call marked `called` is skipped, so a
 * plugin that resolves its own id again can't recurse.
 */
interface SkipCall {
  readonly id: string
  readonly importer: string | undefined
  readonly plugin: VitePlugin
  readonly called?: true
}

/** Members a hook can't use: they need the module graph or a bundle. */
const UNSUPPORTED_CONTEXT_MEMBERS: readonly string[] = [
  'getModuleInfo',
  'getModuleIds',
  'emitFile',
  'getFileName',
  'setAssetSource',
  'load',
]

/**
 * Creates the host. Plugins are ordered as Vite orders them: `enforce: 'pre'`, the rest, then
 * `enforce: 'post'`, and each hook's list by its `order` after that. A plugin's `apply`, `config`
 * and `configResolved` already ran in the bridge.
 * @public
 */
export function createViteHost(options: ViteHostOptions): ViteHost {
  const { plugins, includeReact = false, root } = options
  const skipped: string[] = []
  const kept = plugins.filter((plugin) => {
    if (!includeReact && REACT_PLUGIN.test(plugin.name)) {
      skipped.push(plugin.name)
      return false
    }
    return true
  })
  const ordered = [
    ...kept.filter((plugin) => plugin.enforce === 'pre'),
    ...kept.filter((plugin) => plugin.enforce === undefined),
    ...kept.filter((plugin) => plugin.enforce === 'post'),
  ]
  const tables = {
    buildStart: hookTable(ordered, 'buildStart', root),
    resolveId: hookTable(ordered, 'resolveId', root),
    load: hookTable(ordered, 'load', root),
    transform: hookTable(ordered, 'transform', root),
  }
  const environmentConfig: { readonly consumer: 'server' } =
    options.config === undefined
      ? { consumer: 'server' }
      : Object.create(options.config, { consumer: { value: 'server', enumerable: true } })
  const environment = { name: 'ssr', mode: 'dev', config: environmentConfig } as const
  const meta = { rollupVersion: '4.0.0', rolldownVersion: '1.0.0', watchMode: false } as const
  const watchFiles = new Set<string>()
  const warnings: string[] = []
  const warn = (plugin: string, message: string): void => {
    const text = `[${plugin}] ${message}`
    warnings.push(text)
    options.warn?.(text)
  }

  /** Each plugin's context for each hook, made once: a call adds only its `resolve` and map. */
  const bases = new Map<VitePlugin, Map<HookName, object>>()
  const baseFor = (plugin: VitePlugin, hook: HookName): object => {
    let byHook = bases.get(plugin)
    if (byHook === undefined) {
      byHook = new Map()
      bases.set(plugin, byHook)
    }
    let base = byHook.get(hook)
    if (base !== undefined) return base
    const fail = (message: string): never => {
      throw new ViteHostError(
        'VITE_PLUGIN_FAILED',
        plugin.name,
        `the Vite plugin "${plugin.name}" failed in \`${hook}\`: ${message}`,
      )
    }
    base = {
      parse: (code: string) => {
        const result = parseSync('parse.js', code, { sourceType: 'module' })
        const first = result.errors[0]
        if (first !== undefined) return fail(first.message)
        return result.program
      },
      warn: (message: string | { readonly message: string }) =>
        warn(plugin.name, messageOf(message)),
      error: (message: string | { readonly message: string }) => fail(messageOf(message)),
      addWatchFile: (file: string) => {
        watchFiles.add(file)
      },
      environment,
      meta,
    }
    for (const member of UNSUPPORTED_CONTEXT_MEMBERS) {
      Object.defineProperty(base, member, {
        get: () => {
          throw new ViteHostError(
            'VITE_HOOK_UNSUPPORTED',
            plugin.name,
            `the Vite plugin "${plugin.name}" called \`this.${member}\` in \`${hook}\`, which needs the module graph or a bundle; Provino's Vite host doesn't have one`,
          )
        },
      })
    }
    byHook.set(hook, base)
    return base
  }

  const contextFor = (
    entry: HookEntry,
    hook: HookName,
    calls: readonly SkipCall[],
    currentMap: () => SourceMapV3,
  ): VitePluginContext => {
    const resolve: VitePluginContext['resolve'] = async (source, importer, resolveOptions) => {
      let next: readonly SkipCall[]
      if (resolveOptions?.skipSelf === false) {
        next = calls
      } else {
        const same = calls.findIndex(
          (call) =>
            call.id === source && call.importer === importer && call.plugin === entry.plugin,
        )
        next =
          same === -1
            ? [...calls, { id: source, importer, plugin: entry.plugin }]
            : calls.map((call, index) =>
                index === same ? { ...call, called: true as const } : call,
              )
      }
      return resolveChain(source, importer, next, true)
    }
    return Object.create(baseFor(entry.plugin, hook), {
      resolve: { value: resolve },
      getCombinedSourcemap: { value: currentMap },
    }) as VitePluginContext
  }

  const identityMap = (id: string): SourceMapV3 => ({
    version: 3,
    sources: [id],
    names: [],
    mappings: '',
  })

  async function call(
    entry: HookEntry,
    hook: HookName,
    args: readonly unknown[],
    calls: readonly SkipCall[],
    currentMap: () => SourceMapV3,
  ): Promise<unknown> {
    const { plugin, handler } = entry
    try {
      return await (handler as (this: VitePluginContext, ...rest: unknown[]) => unknown).call(
        contextFor(entry, hook, calls, currentMap),
        ...args,
      )
    } catch (error) {
      if (error instanceof ViteHostError) throw error
      throw new ViteHostError(
        'VITE_PLUGIN_FAILED',
        plugin.name,
        `the Vite plugin "${plugin.name}" failed in \`${hook}\`: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }
  }

  async function resolveChain(
    source: string,
    importer: string | undefined,
    calls: readonly SkipCall[],
    fallback = false,
  ): Promise<{ readonly id: string; readonly external: boolean } | null> {
    const found = await resolveByPlugins(source, importer, calls)
    if (found !== null || !fallback || options.resolve === undefined) return found
    const id = await options.resolve(source, importer)
    return id === null ? null : { id, external: false }
  }

  async function resolveByPlugins(
    source: string,
    importer: string | undefined,
    calls: readonly SkipCall[],
  ): Promise<{ readonly id: string; readonly external: boolean } | null> {
    const skip = new Set<VitePlugin>()
    for (const skipped of calls) {
      if (skipped.called === true || (skipped.id === source && skipped.importer === importer)) {
        skip.add(skipped.plugin)
      }
    }
    for (const entry of tables.resolveId) {
      if (skip.has(entry.plugin) || (entry.id !== undefined && !entry.id(source))) continue
      const result = await call(
        entry,
        'resolveId',
        [source, importer, { ssr: true, isEntry: false, attributes: {}, custom: {} }],
        calls,
        () => identityMap(source),
      )
      if (typeof result === 'string') return { id: result, external: false }
      if (typeof result === 'object' && result !== null && 'id' in result) {
        const { id, external } = result as { readonly id: unknown; readonly external?: unknown }
        if (typeof id === 'string') return { id, external: external === true }
      }
    }
    return null
  }

  let started: Promise<void> | null = null

  return {
    pluginNames: ordered.map((plugin) => plugin.name),
    skipped,
    watchFiles,
    warnings,
    buildStart: () => {
      started ??= (async () => {
        for (const entry of tables.buildStart) {
          await call(entry, 'buildStart', [{}], [], () => identityMap(''))
        }
      })()
      return started
    },
    resolveId: async (source, importer) => {
      const found = await resolveChain(source, importer, [])
      return found === null ? null : classifyViteId(found.id, found.external)
    },
    load: async (id) => {
      for (const entry of tables.load) {
        if (entry.id !== undefined && !entry.id(id)) continue
        const result = await call(entry, 'load', [id, { ssr: true }], [], () => identityMap(id))
        const source = sourceOf(result)
        if (source !== null) return source
      }
      return null
    },
    transform: async (code, id) => {
      let current = code
      const maps: (SourceMapV3 | null)[] = []
      let changed = false
      // A step that changed the code and gave no map leaves positions we can't trace: composing the
      // others would point at the wrong lines, so the result then carries no map.
      let untraceable = false
      // Vite runs its own `vite:oxc` between the `pre` plugins and the rest, so a normal or `post`
      // plugin sees a TypeScript module as JavaScript (compat). JSX is left in (`preserve`): the
      // pipeline compiles it after the host, with the project's JSX settings.
      let stripped = !takesTypeScript(id)
      // What the `pre` plugins made, kept: when no plugin after the strip changes the code, that is
      // the result, so the pipeline strips the module once.
      let beforeStrip: {
        code: string
        mapCount: number
        changed: boolean
        untraceable: boolean
      } | null = null
      let changedAfterStrip = false
      const result = (): ViteSource | null => {
        if (beforeStrip !== null && !changedAfterStrip) {
          if (!beforeStrip.changed) return null
          const kept = maps.slice(0, beforeStrip.mapCount)
          return { code: beforeStrip.code, map: beforeStrip.untraceable ? null : composeMaps(kept) }
        }
        return changed ? { code: current, map: untraceable ? null : composeMaps(maps) } : null
      }
      for (const entry of tables.transform) {
        if (entry.id !== undefined && !entry.id(id)) continue
        // Only before the first normal or `post` plugin that takes the file: one whose filter
        // leaves it out costs no strip.
        if (!stripped && entry.plugin.enforce !== 'pre') {
          stripped = true
          beforeStrip = { code: current, mapCount: maps.length, changed, untraceable }
          const out = stripTypeScript(id, current)
          changed = true
          current = out.code
          maps.push(out.map)
        }
        if (entry.code !== undefined && !entry.code(current)) continue
        const output = await call(entry, 'transform', [current, id, { ssr: true }], [], () => {
          return composeMaps(maps) ?? identityMap(id)
        })
        const source = sourceOf(output)
        if (source === null) continue
        const differs = source.code !== current || source.map !== null
        changed = changed || differs
        if (differs && beforeStrip !== null) changedAfterStrip = true
        if (source.map === null && source.code !== current) untraceable = true
        current = source.code
        maps.push(source.map)
      }
      return result()
    },
  }
}
