// B25g (T11.15's bridge, T3.9): a project whose config has plugins, read through the Vite bridge
// in the coordinator, becomes a neutral project with a module host: the factory ref the worker's
// loader makes the plugin host from (`@provino/transform/vite`'s `viteModuleHost`, which imports
// the config again through the bridge, since plugins can't cross a thread). The bridge loads only
// here, for a project with plugins (D115, `speed`: a run without plugins imports no Vite).
import type { ViteBridgeResult } from '@provino/dialect-vitest/vite-bridge'
import type { Diagnostic, JsonValue, SerializedModuleHost } from '@provino/types'
import type { VitestResolvedConfig, VitestResolvedProject } from './normalize.ts'

/**
 * What the bridge gave for one project, as `vitestProjectToNeutral` applies it. A bridge that
 * could not load Vite gives none: nothing of `plugins` or `define` is applied then.
 * @public
 */
export interface VitestBridged {
  readonly result: ViteBridgeResult
  /** The module host, or `undefined` when no plugin is left to run (none, or only `@vitejs/plugin-react`). */
  readonly moduleHost: SerializedModuleHost | undefined
}

/**
 * The resolved config with what the bridge gave for each project (`bridged[i]` for
 * `projects[i]`): the reader's `resolve` runs the bridge, so its `toNeutral` applies it.
 * @public
 */
export interface VitestBridgedConfig extends VitestResolvedConfig {
  readonly bridged: readonly (VitestBridged | undefined)[]
}

/**
 * `@vitejs/plugin-react`'s plugins, which the host leaves out: Oxc already does JSX. The same test
 * as `@provino/transform/vite`'s `REACT_PLUGIN` (`host.ts`), which skips them in the worker.
 */
const REACT_PLUGIN = /^vite:react/

/**
 * Runs the bridge for every project with plugins (`bridgeVitestProject`), sharing what one root's
 * failure says: a root whose Vite can't be loaded warns once, not once per project.
 * @public
 */
export async function bridgeVitestProjects(
  projects: readonly VitestResolvedProject[],
  diagnostics: Diagnostic[],
): Promise<(VitestBridged | undefined)[]> {
  const failedRoots = new Set<string>()
  const bridged: (VitestBridged | undefined)[] = []
  for (const project of projects) {
    bridged.push(await bridgeVitestProject(project, diagnostics, failedRoots))
  }
  return bridged
}

/**
 * Runs the bridge for a project with plugins: its own `vitest/node` `resolveConfig`, so every
 * plugin's `config` and `configResolved` hook runs. A project whose plugins come from an inline
 * project object (no config file of its own) is not bridged: the worker reads plugins again from a
 * config file, and Vitest's `resolveConfig` takes no inline project to merge over its declaring
 * config, so it stays a named warning.
 * @public
 */
export async function bridgeVitestProject(
  project: VitestResolvedProject,
  diagnostics: Diagnostic[],
  failedRoots: Set<string> = new Set(),
): Promise<VitestBridged | undefined> {
  if (!project.needsVite) return undefined
  if (project.configFile === null) {
    diagnostics.push({
      level: 'warning',
      code: 'VITEST_CONFIG_NOT_APPLIED',
      key: 'plugins',
      message:
        'plugins of an inline project are not run: the worker reads plugins again from a config file, and an inline project has none of its own; move the project to a directory with its own config',
    })
    return undefined
  }
  if (failedRoots.has(project.root)) return undefined
  const { loadViteBridge } = await import('@provino/dialect-vitest/vite-bridge')
  const loaded = await loadViteBridge({
    root: project.root,
    configFile: project.configFile,
    mode: project.mode,
  })
  const { result } = loaded
  for (const warning of result.warnings) {
    diagnostics.push({
      level: 'warning',
      code: 'VITEST_CONFIG_NOT_APPLIED',
      key: 'plugins',
      message: warning,
    })
  }
  // No Vite: the plugins were skipped, so nothing the bridge would have applied is.
  if (loaded.config === null) {
    failedRoots.add(project.root)
    return undefined
  }
  const running = result.plugins.filter((plugin) => !REACT_PLUGIN.test(plugin.name))
  if (running.length === 0) return { result, moduleHost: undefined }
  const options: JsonValue = {
    configFile: project.configFile,
    mode: project.mode,
    bridge: {
      module: import.meta.resolve('@provino/dialect-vitest/vite-bridge'),
      export: 'loadViteBridge',
    },
    baseline: [...result.baseline],
  }
  return {
    result,
    moduleHost: {
      factory: { module: import.meta.resolve('@provino/transform/vite'), export: 'viteModuleHost' },
      options,
    },
  }
}
