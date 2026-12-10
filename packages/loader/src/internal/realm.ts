// The `realm` tier (T2.8, D283): a test file's modules evaluated in the file's own vm context, as
// jest-runtime runs each module's wrapper with `script.runInContext(environment.getVmContext())`.
// The worker compiles one `vm.Script` per record and mode whatever the tier (records, transforms,
// the transform cache and V8's code cache are unchanged: a script is bound to no context, and V8
// accepts its cached data whichever context runs it); a registry picks how a script runs once, in
// its constructor: `runInThisContext()` under `registry` and `none`, `runInContext` of the
// file's context under `realm`. What else the tier changes is the registry's (`registry.ts`):
// every evaluable external is inlined from its first load, a JSON module is parsed with the
// context's `JSON`, and the builtin `vm` is Node's own.
import type { Context, Script } from 'node:vm'
import { runInContext } from 'node:vm'

/** How a registry runs a record's wrapper script, chosen once per registry. */
export type WrapperRunner = (script: Script) => unknown

/** The worker's own realm: `registry` and `none`, and a `realm` file whose context isn't made yet. */
export const runInThisRealm: WrapperRunner = (script) => script.runInThisContext()

/** The file's context reader (`FileRegistryOptions.context`), read at each evaluation. */
export type ContextReader = () => Context | undefined

/**
 * Runs each script in the context `context` answers at that evaluation (the environment makes it
 * after the registry exists, as with the per-file `process`); while it answers `undefined`, in the
 * worker's own realm.
 */
export function contextRunner(context: ContextReader): WrapperRunner {
  return (script) => {
    const current = context()
    return current === undefined ? script.runInThisContext() : script.runInContext(current)
  }
}

/** Each context's own `JSON`, read once. */
const contextJsons = new WeakMap<Context, JSON>()

/**
 * The `JSON` a JSON module is parsed with: the context's own (jest-runtime's `requireModule` parses
 * with the environment global's `JSON`), so its objects and arrays are the file's; the worker's
 * `JSON` without a context.
 */
export function jsonFor(context: ContextReader | null): JSON {
  const current = context?.()
  if (current === undefined) return JSON
  let json = contextJsons.get(current)
  if (json === undefined) {
    json = runInContext('JSON', current) as JSON
    contextJsons.set(current, json)
  }
  return json
}
