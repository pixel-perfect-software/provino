// The realm of the file running now, for the dialect's code that runs in the worker's realm. In
// Jest 30.5.2 a test file runs in a vm context of its own (jest-environment-node's `getVmContext`),
// and jest-runtime evaluates jest-circus, `expect`, jest-matcher-utils, jest-diff, pretty-format
// and @jest/get-type in that same context (`requireInternalModule`), so each checks a value's
// built-ins against the file's own: `expect.any(Number)` takes the test's `7`, jest-diff calls the
// test's regular expression a `regexp`, pretty-format prints the test's window as `[Window]`, and
// `jest.setTimeout` writes the file's global. Provino's copies run in the worker's realm, so at the
// worker's `realm` tier each such check also asks the file's realm, which the worker's host gives
// (`fileRealm()`), and each read or write of "the global" goes to the file's.
//
// Off the `realm` tier the host answers `null` and nothing changes: every check tries the worker's
// own built-in first, so the native and `registry` paths do what they did, plus one call that
// returns `null` where a check would have failed.
//
// The host is the one module-level value here: the vendored matchers and the copies of
// @jest/get-type and pretty-format patched below have no host to ask, the dialect's runtime loads
// once per worker, and `jestModuleScope` sets it as the worker boots (`useFileRealm`), before any file. A worker inside
// another worker's process sets its own; the outer worker never runs at the `realm` tier (it is the
// one running Provino's own tests), so it reads `null` either way.
import { getType as upstreamGetType } from '@jest/get-type'
import { type OptionsReceived, type Plugin, format as upstreamFormat } from 'pretty-format'

/** What the realm needs of the worker's host: absent on a host that has no tiers. */
export interface FileRealmHost {
  fileRealm?(): typeof globalThis | null
}

let realmHost: FileRealmHost | undefined

/** Makes `host` the one asked for the file's realm: called once, as the worker boots. */
export function useFileRealm(host: FileRealmHost): void {
  realmHost = host
}

/** The global of the file running now at the `realm` tier, else `null`. */
export function fileRealm(): typeof globalThis | null {
  return realmHost?.fileRealm?.() ?? null
}

/** The global the file's code runs on: its realm's at the `realm` tier, else the worker's. */
export function fileGlobal(): typeof globalThis {
  return fileRealm() ?? globalThis
}

/** A built-in constructor that has a twin in every realm. */
export type IntrinsicName =
  | 'AggregateError'
  | 'Array'
  | 'BigInt'
  | 'Boolean'
  | 'Error'
  | 'Function'
  | 'Number'
  | 'Object'
  | 'RegExp'
  | 'String'
  | 'Symbol'

/** Whether `value` is the built-in `name`: the worker's, or the file realm's. */
export function isIntrinsic(value: unknown, name: IntrinsicName): boolean {
  if (value === globalThis[name]) return true
  const realm = fileRealm()
  return realm !== null && value === realm[name]
}

/** The built-ins `expect.any` names a type for (asymmetricMatchers' `Any`). */
export type AnyIntrinsicName =
  | 'Array'
  | 'BigInt'
  | 'Boolean'
  | 'Function'
  | 'Number'
  | 'Object'
  | 'String'
  | 'Symbol'

const ANY_INTRINSICS: readonly AnyIntrinsicName[] = [
  'String',
  'Number',
  'Function',
  'Boolean',
  'BigInt',
  'Symbol',
  'Object',
  'Array',
]

/**
 * Which of `expect.any`'s built-ins `value` is, the worker's or the file realm's, else
 * `undefined`: one read of the file's realm for every name, where `isIntrinsic` reads it each time.
 */
export function intrinsicNameOf(value: unknown): AnyIntrinsicName | undefined {
  for (const name of ANY_INTRINSICS) if (value === globalThis[name]) return name
  const realm = fileRealm()
  if (realm === null) return undefined
  for (const name of ANY_INTRINSICS) if (value === realm[name]) return name
  return undefined
}

/** What `instanceof` the built-in `N` says a value is. */
export type InstanceOfIntrinsic<N extends IntrinsicName> = (typeof globalThis)[N] extends abstract new (
  ...args: never[]
) => infer I
  ? I
  : object

/** `value instanceof <name>`: of the worker's built-in, or of the file realm's. */
export function isInstanceOf<N extends IntrinsicName>(
  value: unknown,
  name: N,
): value is InstanceOfIntrinsic<N> {
  if (value instanceof globalThis[name]) return true
  const realm = fileRealm()
  if (realm === null) return false
  const other: unknown = realm[name]
  return typeof other === 'function' && value instanceof other
}

type GetType = typeof upstreamGetType
type Format = typeof upstreamFormat

/** `original` (a copy of @jest/get-type's `getType`), where the file realm's classes count too. */
function realmGetType(original: GetType): GetType {
  return (value) => {
    const type = original(value)
    if (type !== 'object') return type
    const realm = fileRealm()
    if (realm === null) return type
    const made: unknown = (value as { constructor?: unknown }).constructor
    if (made === realm.RegExp) return 'regexp'
    if (made === realm.Map) return 'map'
    if (made === realm.Set) return 'set'
    if (made === realm.Date) return 'date'
    return type
  }
}

/**
 * @jest/get-type's `getType`, where `regexp`, `map`, `set` and `date` are also the file realm's
 * classes (its own reads `value.constructor === RegExp` of the realm it runs in).
 */
export const getType: GetType = realmGetType(upstreamGetType)

/** The plugin `windowPlugin` made for each window, so a file's prints share one. */
const windowPlugins = new WeakMap<object, Plugin>()

/** pretty-format's `[Window]` (its `isWindow`), for a window that is the file's. */
function windowPlugin(window: object): Plugin {
  let plugin = windowPlugins.get(window)
  if (plugin === undefined) {
    plugin = {
      test: (value: unknown) => value === window,
      serialize: (value: { constructor?: { name?: unknown } }) => {
        const name = value.constructor?.name
        return `[${typeof name === 'string' && name !== '' ? name : 'Object'}]`
      },
    }
    windowPlugins.set(window, plugin)
  }
  return plugin
}

/** `original` (a copy of pretty-format's `format`), where the file realm's window is `[Window]` too. */
function realmFormat(original: Format): Format {
  return (value: unknown, options?: OptionsReceived): string => {
    const realm = fileRealm()
    const window: unknown = realm === null ? undefined : Reflect.get(realm, 'window')
    if (typeof window !== 'object' || window === null) return original(value, options)
    if (window === Reflect.get(globalThis, 'window')) return original(value, options)
    return original(value, {
      ...options,
      plugins: [windowPlugin(window), ...(options?.plugins ?? [])],
    })
  }
}

/**
 * pretty-format's `format`, where the file realm's window prints as `[Window]` too (its own
 * `isWindow` reads the `window` of the realm it runs in). A file with no window prints as before.
 */
export const format: Format = realmFormat(upstreamFormat)

/** What `patchRealmAware` wraps in each package's exports: the export's name and its wrapper. */
const REALM_AWARE: Readonly<Record<string, readonly [string, (original: never) => unknown]>> = {
  '@jest/get-type': ['getType', realmGetType],
  'pretty-format': ['format', realmFormat],
}

/** The exports objects already wrapped. */
const patched = new WeakSet<object>()

/** What `patchRealmAware` could not do, one line per package. */
export type RealmPatchProblems = readonly string[]

/**
 * Makes the copies of @jest/get-type and pretty-format that `load` finds realm-aware: their
 * `getType` and `format` exports become wrappers of their own, as above. jest-matcher-utils and
 * jest-diff read each export at the call (`(0, _getType.getType)(a)`), so their messages see the
 * file's built-ins too. Each wrapper calls the copy's own function, and does only that off the
 * `realm` tier. Each package's exports are a plain object a CommonJS build assigns. A package that
 * can't be loaded, has no such function, or whose exports refuse the wrapper (frozen, or an ES
 * module namespace) is left as it is and named in the result: off the `realm` tier that changes
 * nothing, and at it the caller fails (`JestRealmPatchError`).
 */
export function patchRealmAware(load: (name: string) => unknown): RealmPatchProblems {
  const problems: string[] = []
  for (const [name, [key, wrap]] of Object.entries(REALM_AWARE)) {
    let exports: unknown
    try {
      exports = load(name)
    } catch (error) {
      problems.push(`${name} could not be loaded (${error instanceof Error ? error.message : String(error)})`)
      continue
    }
    if (typeof exports !== 'object' || exports === null) {
      problems.push(`${name}'s exports are not an object`)
      continue
    }
    if (patched.has(exports)) continue
    const original: unknown = Reflect.get(exports, key)
    if (typeof original !== 'function') {
      problems.push(`${name} has no ${key} function`)
      continue
    }
    const wrapper = wrap(original as never)
    if (!Reflect.set(exports, key, wrapper) || Reflect.get(exports, key) !== wrapper) {
      problems.push(`${name}'s ${key} export can't be replaced (its exports are frozen or a module namespace)`)
      continue
    }
    patched.add(exports)
  }
  return problems
}

/**
 * The Jest dialect could not make the copies of @jest/get-type and pretty-format that
 * jest-matcher-utils and jest-diff load see a test file's realm, so at the `realm` tier their
 * failure messages would name the file's values wrongly (a regular expression as an object). Thrown
 * for each file of a worker at that tier; no other tier asks.
 */
export class JestRealmPatchError extends Error {
  readonly code = 'JEST_REALM_PATCH_FAILED'
  constructor(problems: RealmPatchProblems) {
    super(
      `The Jest dialect can't make jest-matcher-utils and jest-diff read a test file's own built-ins at the realm isolation tier: ${problems.join('; ')}. Run the project at the registry tier, or install the versions the dialect pins.`,
    )
    this.name = 'JestRealmPatchError'
  }
}
