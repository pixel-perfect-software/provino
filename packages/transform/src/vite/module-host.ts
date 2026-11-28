// The worker's side of a Vite project's plugins (B25g, T3.9): the loader's `ModuleHost`, made by
// `viteModuleHost` once per worker from `loader.moduleHost`. Plugins are functions and can't cross a
// thread (NN4), so the worker imports the project's config again through the bridge the options
// name (`@provino/dialect-vitest/vite-bridge`'s `loadViteBridge`, by ref: this package imports no
// dialect), which runs the project's own `vitest/node` `resolveConfig` and so every plugin's
// `config` and `configResolved` hook, then hands the live plugins to `createViteHost`.
import { isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { JsonValue, ModuleHost, ModuleHostContext, ModuleHostFactory } from '@provino/types'
import { ViteHostError } from './errors.ts'
import {
  createViteHost,
  type VitePlugin,
  type VitePluginIdentity,
  viteHostFingerprint,
} from './host.ts'

/**
 * What `loader.moduleHost.options` holds for a Vite project (data only).
 * @public
 */
export interface ViteModuleHostOptions {
  /** The project's root, which its `vitest/node` is resolved from. */
  readonly root: string
  /** The config file, or `false` for none. */
  readonly configFile: string | false
  readonly mode: string
  /** The bridge's module (absolute, D21) and the export that is `loadViteBridge`. */
  readonly bridge: { readonly module: string; readonly export: string }
  /** Run `@vitejs/plugin-react` too (Oxc already does JSX, so it is left out by default). */
  readonly includeReact?: boolean
}

/** `loadViteBridge`'s shape, as far as the worker reads it. */
type LoadBridge = (options: {
  readonly root: string
  readonly configFile: string | false
  readonly mode: string
}) => Promise<{
  readonly result: {
    readonly plugins: readonly VitePluginIdentity[]
    readonly configHash: string | null
    readonly warnings: readonly string[]
  }
  readonly plugins: readonly unknown[]
  readonly config?: unknown
}>

function isRecord(value: JsonValue | unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalid(message: string): never {
  throw new ViteHostError('VITE_HOST_INVALID_OPTIONS', '', `loader.moduleHost.options: ${message}`)
}

/** The options, checked: they crossed a link. */
export function viteModuleHostOptions(value: JsonValue): ViteModuleHostOptions {
  if (!isRecord(value)) return invalid('must be an object')
  const { root, configFile, mode, bridge, includeReact } = value
  if (typeof root !== 'string' || !isAbsolute(root)) return invalid('root must be an absolute path')
  if (configFile !== false && (typeof configFile !== 'string' || !isAbsolute(configFile))) {
    return invalid('configFile must be an absolute path or false')
  }
  if (typeof mode !== 'string') return invalid('mode must be a string')
  if (!isRecord(bridge) || typeof bridge.module !== 'string' || typeof bridge.export !== 'string') {
    return invalid('bridge must be a { module, export } ref')
  }
  if (includeReact !== undefined && typeof includeReact !== 'boolean') {
    return invalid('includeReact must be a boolean')
  }
  return {
    root,
    configFile,
    mode,
    bridge: { module: bridge.module, export: bridge.export },
    ...(includeReact === undefined ? {} : { includeReact }),
  }
}

async function importBridge(ref: ViteModuleHostOptions['bridge']): Promise<LoadBridge> {
  const url = isAbsolute(ref.module) ? pathToFileURL(ref.module).href : ref.module
  const module: unknown = await import(url)
  const exported = isRecord(module) ? module[ref.export] : undefined
  if (typeof exported !== 'function') {
    return invalid(`bridge ${ref.module} has no function export "${ref.export}"`)
  }
  return exported as LoadBridge
}

/**
 * The `ModuleHostFactory` a Vite project's `loader.moduleHost` names: the project's plugins, read
 * again in this worker, as the loader's module host. `buildStart` runs once, here.
 * @public
 */
export const viteModuleHost: ModuleHostFactory = async (
  context: ModuleHostContext,
): Promise<ModuleHost> => {
  const options = viteModuleHostOptions(context.options)
  const loadBridge = await importBridge(options.bridge)
  const loaded = await loadBridge({
    root: options.root,
    configFile: options.configFile,
    mode: options.mode,
  })
  const host = createViteHost({
    root: options.root,
    plugins: loaded.plugins as readonly VitePlugin[],
    ...(options.includeReact === undefined ? {} : { includeReact: options.includeReact }),
    resolve: context.resolve,
    ...(typeof loaded.config === 'object' && loaded.config !== null
      ? { config: loaded.config }
      : {}),
    warn: (message) => process.emitWarning(message, { code: 'PROVINO_VITE_PLUGIN_WARNING' }),
  })
  await host.buildStart()
  return {
    fingerprint: viteHostFingerprint(loaded.result.plugins, loaded.result.configHash),
    resolveId: (specifier, importer) => host.resolveId(specifier, importer),
    load: (id) => host.load(id),
    transform: (code, id) => host.transform(code, id),
  }
}
