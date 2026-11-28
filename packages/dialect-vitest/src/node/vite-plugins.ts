// B25g (T11.15's bridge, T3.9): a project whose config has plugins, read through the Vite bridge
// in the coordinator, becomes a neutral project with a module host: the factory ref the worker's
// loader makes the plugin host from (`@provino/transform/vite`'s `viteModuleHost`, which imports
// the config again through the bridge, since plugins can't cross a thread), and the host's part of
// the transform cache's key. The bridge loads only here, for a project with plugins (D115, `speed`:
// a run without plugins imports no Vite).
import { createHash } from 'node:crypto'
import type { ViteBridgeResult } from '@provino/dialect-vitest/vite-bridge'
import type { Diagnostic, JsonValue, SerializedModuleHost } from '@provino/types'
import type { VitestResolvedProject } from './normalize.ts'

/**
 * What the bridge gave for one project, as `vitestProjectToNeutral` applies it.
 * @public
 */
export interface VitestBridged {
  readonly result: ViteBridgeResult
  /** The module host, or `undefined` when no plugin is left to run (none, or only `@vitejs/plugin-react`). */
  readonly moduleHost: SerializedModuleHost | undefined
}

/** `@vitejs/plugin-react`'s plugins, which the host leaves out: Oxc already does JSX. */
const REACT_PLUGIN = /^vite:react/

/**
 * Runs the bridge for a project with plugins: its own `vitest/node` `resolveConfig`, so every
 * plugin's `config` and `configResolved` hook runs. A project whose plugins come from an inline
 * project object (no config file of its own) is not bridged: the worker could not read them again.
 * @public
 */
export async function bridgeVitestProject(
  project: VitestResolvedProject,
  diagnostics: Diagnostic[],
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
  const running = result.plugins.filter((plugin) => !REACT_PLUGIN.test(plugin.name))
  if (running.length === 0) return { result, moduleHost: undefined }
  const options: JsonValue = {
    root: project.root,
    configFile: project.configFile,
    mode: project.mode,
    bridge: {
      module: import.meta.resolve('@provino/dialect-vitest/vite-bridge'),
      export: 'loadViteBridge',
    },
  }
  // The plugins (names, versions, their hooks' code) and the config file's text: a change to any
  // of them misses the transform cache.
  const fingerprint = createHash('sha256')
    .update(JSON.stringify({ plugins: result.plugins, configHash: result.configHash }))
    .digest('hex')
  return {
    result,
    moduleHost: {
      factory: { module: import.meta.resolve('@provino/transform/vite'), export: 'viteModuleHost' },
      options,
      fingerprint,
    },
  }
}
