// The `realm` isolation tier's wiring of a file (D283): each file runs in its environment's vm
// context, which exists only after the file's registry does, so the loader and the module-mock
// registry read it through a holder that the file's environment fills. Every other tier makes no
// holder and reads nothing here.
import type { Context } from 'node:vm'
import type { AutomockIntrinsics } from '@provino/mock'
import type {
  EnvironmentInstance,
  EnvironmentRealm,
  FileRealmEnvironment,
  IsolationTier,
} from '@provino/types'

/** The tier a worker's files run at: `process` is the pool's business. */
export type FileTier = Exclude<IsolationTier, 'process'>

/**
 * The `realm` tier's file context: empty until the file's environment made it, which happens after
 * the registry exists; the loader reads it at each evaluation and refuses one while it is empty
 * (`LOADER_NO_REALM_CONTEXT`).
 * @internal
 */
export interface RealmContext {
  value: Context | undefined
  /** The context's global, set with `value`: whose built-ins an automock is made of. */
  global: typeof globalThis | undefined
}

/** What the dialect asked to hear of each `realm` file's global (`GlobalsHost.onFileRealm`). */
export type FileRealmListener = (
  global: typeof globalThis,
  environment: FileRealmEnvironment,
) => void

/**
 * A new, empty file context at the `realm` tier; `undefined` at every other.
 * @internal
 */
export function newRealmContext(tier: FileTier): RealmContext | undefined {
  return tier === 'realm' ? { value: undefined, global: undefined } : undefined
}

/**
 * The loader's reader of `holder`. Module-level, so it keeps only the holder, never a file's scope.
 * @internal
 */
export function readRealmContext(holder: RealmContext): () => Context | undefined {
  return () => holder.value
}

/**
 * The module-mock registry's reader of the intrinsics of `holder`'s global; module-level too.
 * @internal
 */
export function readRealmIntrinsics(holder: RealmContext): () => AutomockIntrinsics | undefined {
  return () => holder.global
}

/**
 * The environment realm a tier's files run in: a vm context of their own under `realm`.
 * @internal
 */
export function realmOf(tier: FileTier): EnvironmentRealm {
  return tier === 'realm' ? 'context' : 'worker'
}

/**
 * At the `realm` tier, the reader of the global of the file running now (`scope` answers that
 * file's scope): what `expect` makes a failure's error and its state of, and what the dialect
 * reads (`GlobalsHost.fileRealm`). The scope holds the global weakly, so after the file's teardown
 * it still answers for as long as the realm lives. `undefined` at every other tier, so nothing
 * asks.
 * @internal
 */
export function fileGlobalReader(
  tier: FileTier,
  scope: () => { readonly realmGlobal: WeakRef<typeof globalThis> | undefined } | undefined,
): (() => typeof globalThis | null) | undefined {
  return tier === 'realm' ? () => scope()?.realmGlobal?.deref() ?? null : undefined
}

/**
 * Fills `realm` from the file's environment `instance` and readies the context for the file: the
 * policy's `stackTraceLimit` (`traceLimit`) on the context's own `Error` too (jest-environment-node
 * 30.5.2 sets its context's to 100, L198), and the process-wide slots (the matcher registry, the
 * lazy runtime, the native API) on its global, where code running in the context (a package's own
 * `expect`) reads them (`copySlots`). Returns the context's global.
 * @internal
 */
export function enterFileRealm(
  realm: RealmContext,
  instance: EnvironmentInstance,
  traceLimit: number | null,
  copySlots: (target: object) => void,
): typeof globalThis {
  const { global } = instance
  realm.value = instance.context
  realm.global = global
  const contextError: unknown = Reflect.get(global, 'Error')
  if (traceLimit !== null && typeof contextError === 'function') {
    Reflect.set(contextError, 'stackTraceLimit', traceLimit)
  }
  copySlots(global)
  return global
}

/**
 * Tells each listener the file's global and its environment: what the dialect's runner does to a
 * context it made, before any of the file's code runs. A listener that throws fails the file.
 * @internal
 */
export function tellFileRealm(
  listeners: readonly FileRealmListener[],
  global: typeof globalThis,
  environment: FileRealmEnvironment,
): void {
  for (const listener of listeners) listener(global, environment)
}
