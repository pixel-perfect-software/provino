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
import { createViteHost, type VitePlugin } from './host.ts'

/**
 * What `loader.moduleHost.options` holds for a Vite project (data only).
 * @public
 */
export interface ViteModuleHostOptions {
  /** The config file, or `false` for none. */
  readonly configFile: string | false
  readonly mode: string
  /** The bridge's module (absolute, D21) and the export that is `loadViteBridge`. */
  readonly bridge: { readonly module: string; readonly export: string }
  /**
   * The names of Vite's and Vitest's own plugins (a resolve with no config file), as the
   * coordinator's bridge found them, so the worker's bridge doesn't resolve that again. Absent: the
   * worker's bridge resolves them itself.
   */
  readonly baseline?: readonly string[]
}

/**
 * `loadViteBridge`'s shape, as far as the worker reads it (`@provino/dialect-vitest/vite-bridge`'s
 * type test holds that `loadViteBridge` is one).
 * @public
 */
export type ViteBridgeLoader = (options: {
  readonly root: string
  readonly configFile: string | false
  readonly mode: string
  readonly baseline?: readonly string[]
}) => Promise<{
  readonly plugins: readonly unknown[]
  readonly config: unknown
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
  const { configFile, mode, bridge, baseline } = value
  if (configFile !== false && (typeof configFile !== 'string' || !isAbsolute(configFile))) {
    return invalid('configFile must be an absolute path or false')
  }
  if (typeof mode !== 'string') return invalid('mode must be a string')
  if (!isRecord(bridge) || typeof bridge.module !== 'string' || typeof bridge.export !== 'string') {
    return invalid('bridge must be a { module, export } ref')
  }
  if (
    baseline !== undefined &&
    (!Array.isArray(baseline) || !baseline.every((name) => typeof name === 'string'))
  ) {
    return invalid('baseline must be a list of plugin names')
  }
  return {
    configFile,
    mode,
    bridge: { module: bridge.module, export: bridge.export },
    ...(baseline === undefined ? {} : { baseline: baseline as readonly string[] }),
  }
}

async function importBridge(ref: ViteModuleHostOptions['bridge']): Promise<ViteBridgeLoader> {
  const url = isAbsolute(ref.module) ? pathToFileURL(ref.module).href : ref.module
  const module: unknown = await import(url)
  const exported = isRecord(module) ? module[ref.export] : undefined
  if (typeof exported !== 'function') {
    return invalid(`bridge ${ref.module} has no function export "${ref.export}"`)
  }
  return exported as ViteBridgeLoader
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
    root: context.root,
    configFile: options.configFile,
    mode: options.mode,
    ...(options.baseline === undefined ? {} : { baseline: options.baseline }),
  })
  const host = createViteHost({
    root: context.root,
    plugins: loaded.plugins as readonly VitePlugin[],
    resolve: context.resolve,
    ...(typeof loaded.config === 'object' && loaded.config !== null
      ? { config: loaded.config }
      : {}),
    warn: (message) => process.emitWarning(message, { code: 'PROVINO_VITE_PLUGIN_WARNING' }),
  })
  await host.buildStart()
  return { resolveId: host.resolveId, load: host.load, transform: host.transform }
}
