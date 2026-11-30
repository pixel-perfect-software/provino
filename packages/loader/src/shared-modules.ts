// B29b: the user modules of the `none` tier's shared registry, as the worker's shared-state check
// reads them. Under `none` every file of a worker sees the instances an earlier file evaluated, so
// a value one file writes into a module's exports is what the next file starts with. The worker
// fingerprints those exports between files; this is how it reaches them without the loader's
// contract (`Loader`, in `@provino/types`) growing a member for it.
import type { Loader, ModuleId } from '@provino/types'

/**
 * One user module of the shared registry, as it is now.
 * @public
 */
export interface SharedModule {
  readonly id: ModuleId
  /**
   * What the module exports: `module.exports` of a CommonJS module, as it is now; the loader's
   * exports object of an ES module (its getters read the live bindings and run no user code) or
   * of a JSON module (its `default` is the data).
   */
  readonly exports: unknown
  /** Whether `exports` is the loader's own object (an ES or JSON module), not the module's. */
  readonly esm: boolean
}

/**
 * The `none` tier's shared registry of one loader: never a `node_modules` file, never an
 * `isolateModules` layer or an automock's scratch load, only the instances every file shares.
 * @public
 */
export interface SharedModules {
  /** Every user module the shared registry holds that has finished evaluating, in load order. */
  current(): readonly SharedModule[]
  /**
   * Hears each user module the shared registry finishes evaluating from now on (once per
   * evaluation: a module evaluated again, after `invalidate` or `resetModules`, is heard again).
   * Returns the function that stops it. With no listener the registry calls nothing.
   */
  onEvaluated(listener: (module: SharedModule) => void): () => void
}

const views = new WeakMap<Loader, SharedModules>()

/**
 * Makes `view` the shared modules of `loader` (`createLoader` calls it once).
 * @internal
 */
export function registerSharedModules(loader: Loader, view: SharedModules): void {
  views.set(loader, view)
}

/**
 * The shared modules of a loader `createLoader` (or `createProjectLoader`) made; `undefined` for
 * any other `Loader`.
 * @public
 */
export function sharedModulesOf(loader: Loader): SharedModules | undefined {
  return views.get(loader)
}
