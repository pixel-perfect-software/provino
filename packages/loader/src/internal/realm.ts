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
import { LoaderError } from '../errors.ts'

/** How a registry runs a record's wrapper script, chosen once per registry. */
export type WrapperRunner = (script: Script) => unknown

/** The worker's own realm: `registry` and `none`. */
export const runInThisRealm: WrapperRunner = (script) => script.runInThisContext()

/** The file's context reader (`FileRegistryOptions.context`), read at each evaluation. */
export type ContextReader = () => Context | undefined

/**
 * The context `context` answers now. A `realm` file's module never falls back to the worker's own
 * realm: one evaluated there would hand the file the worker's built-ins, so an evaluation before
 * the environment made the context (or after its reader let go of it) throws
 * `LOADER_NO_REALM_CONTEXT`.
 */
export function currentContext(context: ContextReader): Context {
  const current = context()
  if (current === undefined) {
    throw new LoaderError(
      'LOADER_NO_REALM_CONTEXT',
      "a module of a file at the isolation tier 'realm' was evaluated while the file has no vm context: its environment makes the context before any of the file's modules runs",
    )
  }
  return current
}

/**
 * Runs each script in the context `context` answers at that evaluation (the environment makes it
 * after the registry exists, as with the per-file `process`); `currentContext` throws while there is
 * none.
 */
export function contextRunner(context: ContextReader): WrapperRunner {
  return (script) => script.runInContext(currentContext(context))
}

/** `import()` as a context's code makes it: what `contextImport` returns. */
export type ContextImport = (
  specifier: unknown,
  load: (specifier: string) => Promise<object>,
) => Promise<object>

/** Each context's own `import()` helper, made once. */
const contextImports = new WeakMap<Context, ContextImport>()

/**
 * `import()` made in the context: the specifier's ToString (a Symbol's `TypeError`) and the promise
 * the call returns are the context's own, as V8's `import()` in a module jest-runtime evaluates
 * there makes them (`cli/dynamic-import-url-specifier`: `toBeInstanceOf(Promise)`, `rejects.toThrow(TypeError)`).
 * The registry's load stays the worker's; the context's promise adopts it.
 */
export function contextImport(context: ContextReader): ContextImport {
  const current = currentContext(context)
  let made = contextImports.get(current)
  if (made === undefined) {
    made = runInContext(
      '(specifier, load) => new Promise((resolve) => { resolve(load(`${specifier}`)) })',
      current,
    ) as ContextImport
    contextImports.set(current, made)
  }
  return made
}

/** Each context's own `JSON`, read once. */
const contextJsons = new WeakMap<Context, JSON>()

/**
 * The `JSON` a JSON module is parsed with: the context's own (jest-runtime's `requireModule` parses
 * with the environment global's `JSON`), so its objects and arrays are the file's; the worker's
 * `JSON` outside the `realm` tier.
 */
export function jsonFor(context: ContextReader | null): JSON {
  if (context === null) return JSON
  const current = currentContext(context)
  let json = contextJsons.get(current)
  if (json === undefined) {
    json = runInContext('JSON', current) as JSON
    contextJsons.set(current, json)
  }
  return json
}
