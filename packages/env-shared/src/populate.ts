// T8.2: `populateGlobal` and its restore. The semantics are Vitest 5.0.5's `populateGlobal`
// (`packages/vitest/src/integrations/env/utils.ts`), kept line for line where they decide what a
// test sees: which keys are copied, write-through accessors with an override map, bound
// functions, `window`/`self`/`top`/`parent` as the global (plain assignment, Vitest's rule, except
// under `selfReferenceAccessors`), `document.defaultView`. Two changes make the restore exact: descriptors are captured (as Vitest does for the keys it overrides)
// for every key it touches, `window` and its three siblings included, and `restore` puts back
// exactly those and deletes the rest. A third difference changes no result: the list of keys is
// computed once for a run of windows with the same own names, not for every window. A fourth is
// an option Vitest has no counterpart for: `nodeInternalKeys` gives Node's own code (a reader in a
// `node:internal/` file, found from one captured frame) the global's earlier value of a listed key,
// as Node's built-ins see it when the window is a realm of its own (Jest's).
import type { GlobalReadWatch } from '@provino/types'
import { callerFileName } from './caller.ts'
import { KEYS } from './vendor/vitest/jsdom-keys.ts'

const SKIP_KEYS: readonly string[] = ['window', 'self', 'top', 'parent']
/** The vendored keys as a set: `windowKeys` tests membership for every key of a window. */
const VENDORED_KEYS: ReadonlySet<string> = new Set(KEYS)

/**
 * @public
 */
export interface PopulateOptions {
  /**
   * Bind the window's functions to the window: happy-dom's `addEventListener` and others rely on
   * `this`, and jsdom prefers the implementation behind symbols the global doesn't have.
   */
  readonly bindFunctions?: boolean
  /**
   * With `bindFunctions`, leave a function that carries static members of its own unbound, as a
   * bound function has none of them. A lower-case key can hold one (Jest's jsdom environment
   * exposes `Symbol` as `jest-symbol-do-not-touch`, and `webkitURL` has `canParse`). Default
   * `false`, which is Vitest's rule.
   */
  readonly keepStatics?: boolean
  /** Keys to copy besides the window's own names and the built-in list. */
  readonly additionalKeys?: readonly string[]
  /**
   * Make `window`, `self`, `top`, `parent` and `document.defaultView` the global (default `true`).
   * Off for an environment that isn't a window (Node's, the edge runtime's): its code must not
   * see a `window`.
   */
  readonly selfReferences?: boolean
  /**
   * With `selfReferences`, define `window`, `self`, `top` and `parent` as accessors that return the
   * global when the window has them as accessors (jsdom's are), instead of as data properties.
   * Jest's test code runs inside the window, whose names are getters, so a test can spy on one
   * (`spyOn(globalThis, 'window', 'get')`). Each accessor is enumerable and always configurable,
   * because the worker's global outlives the file (jsdom 26 and later make the window's own
   * `window` and `top` non-configurable, which could be neither restored nor defined by the
   * next file). It follows the window's descriptor for the setter: where the window has one
   * (jsdom's "replaceable" `self` and `parent`) assigning replaces the property with the value,
   * as jsdom's does; where it has none, assigning in strict code throws. A name the window has as
   * data (happy-dom's `window`) stays data. Default `false`, which is Vitest's rule: plain
   * assignment.
   */
  readonly selfReferenceAccessors?: boolean
  /**
   * Keys whose reads by Node's own code (the code reading the key is in a `node:internal/` file)
   * give the value the global held before it was populated, while every other reader gets the
   * window's. Jest's test code runs inside the window while Node's built-ins read the real global,
   * so a built-in that constructs by a global's name (`FormData` making its entries with `File`)
   * builds Node's class, not the window's. A key the global did not have, or whose value the window
   * holds too, is populated as any other. Each read of a listed key captures one stack frame.
   * Default none.
   */
  readonly nodeInternalKeys?: readonly string[]
  /**
   * For a key the window holds as a replaceable accessor (an own getter whose setter replaces the
   * property with the value written, as jsdom's `event`, `screen` and `origin` are), read the
   * window's own getter rather than its current value, and let a write that replaced the window's
   * property make the global's property the same plain value, with no override kept. A test that
   * saves the global's descriptor, assigns, and defines the saved descriptor again (React's
   * development build does this with `event` around every event it dispatches) then reads the
   * window's live value again, as it does in Jest, where the test's global is the window. A
   * setter that keeps the property an accessor (an event handler such as `onclick`) works as
   * without the option. Default `false`, which is Vitest's rule: a write is an override the
   * getter returns from then on.
   */
  readonly replaceableAccessors?: boolean
  /**
   * Copy the source's own names (and `additionalKeys`) only, and copy `window`, `self`, `top` and
   * `parent` as any other own name. A name on the built-in list of window keys is copied over the
   * global's own when the source has it (a Node environment's `navigator` or `Event` of its own);
   * a listed name the source lacks is left as the global holds it. For a global that is not a
   * window but stands for the test's global, such as a Node environment's: the test sees the names
   * that global has, a `window` it holds as a property among them, and none of the window names it
   * lacks. Use it with `selfReferences` off. Default `false`, which is Vitest's rule.
   */
  readonly ownKeysOnly?: boolean
}

/** The window's own getter of a key that has both a getter and a setter, or `undefined`. */
function ownAccessorGetter(win: object, key: string): (() => unknown) | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(win, key)
  return descriptor?.get !== undefined && descriptor.set !== undefined ? descriptor.get : undefined
}

/** Whether the code that called `getter` is a Node built-in. */
function readByNodeInternals(getter: () => unknown): boolean {
  return callerFileName(getter)?.startsWith('node:internal/') === true
}

/**
 * The value Node's own code keeps reading for a listed key: the global's before it was populated,
 * a lazy accessor read once now. `undefined` when there is nothing to tell apart: the global had no
 * such key, or the window holds the same value (a Node environment's).
 */
function nodeValueOf(
  original: PropertyDescriptor | undefined,
  target: object,
  windowValue: unknown,
): { readonly value: unknown } | undefined {
  if (original === undefined) return undefined
  const value = 'value' in original ? original.value : original.get?.call(target)
  return value === windowValue ? undefined : { value }
}

/**
 * What `populateGlobal` did, and the means to undo it.
 * @public
 */
export interface Populated extends GlobalReadWatch {
  /** Every key defined on the global, the four self-references included. */
  readonly keys: ReadonlySet<string>
  /** The descriptors the global held for a key before, by key. */
  readonly originals: ReadonlyMap<string | symbol, PropertyDescriptor>
  /**
   * Deletes every key populated and defines each original descriptor again. The global's own
   * names and every descriptor are as they were (key order aside: V8 keeps insertion order, so a
   * key that was deleted and redefined moves to the end).
   */
  restore(): void
}

function isClassLikeName(name: string): boolean {
  return name[0] === name[0]?.toUpperCase()
}

const FUNCTION_OWN: ReadonlySet<string> = new Set([
  'length',
  'name',
  'prototype',
  'arguments',
  'caller',
])

/** Whether a function has own members besides the ones every function has. */
function hasStatics(member: object): boolean {
  return Reflect.ownKeys(member).some((key) => typeof key === 'symbol' || !FUNCTION_OWN.has(key))
}

type Loose = Record<string | symbol, unknown>

/**
 * The part of a window's key list that depends on the window and the options, not on the global:
 * every candidate once, in copy order, `window`/`self`/`top`/`parent` left out, with whether the
 * key is copied even when the global already has it (it is on the built-in or additional list).
 */
interface Candidates {
  /** The window's own names this was computed for: a window whose names differ never reuses it. */
  readonly names: readonly string[]
  readonly additional: readonly string[]
  /** Computed for `ownKeysOnly`. */
  readonly own: boolean
  readonly keys: readonly string[]
  readonly listed: readonly boolean[]
}

/**
 * The last list computed. The output depends only on the window's own names, the additional keys
 * and the key list, not on the window's prototype (jsdom builds a new one per window), so one
 * entry serves every window of a kind and memory stays bounded.
 */
let last: Candidates | undefined

/**
 * How many times a window's key list was computed from scratch in this worker (tests read it).
 * @internal
 */
export const windowKeyComputations: { count: number } = { count: 0 }

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let at = 0; at < a.length; at++) if (a[at] !== b[at]) return false
  return true
}

function computeCandidates(
  names: readonly string[],
  additionalKeys: readonly string[],
  own: boolean,
): Candidates {
  windowKeyComputations.count++
  const additional = new Set(additionalKeys)
  const seen = new Set<string>()
  const keys: string[] = []
  const listed: boolean[] = []
  for (const key of own ? [...additional, ...names] : [...additional, ...KEYS, ...names]) {
    if ((!own && SKIP_KEYS.includes(key)) || seen.has(key)) continue
    seen.add(key)
    keys.push(key)
    // Under `own` a listed name the source has is still copied over the global's; only the listed
    // names it lacks are dropped (they are not candidates).
    listed.push(additional.has(key) || VENDORED_KEYS.has(key))
  }
  return { names, additional: [...additionalKeys], own, keys, listed }
}

/**
 * The keys to copy: the built-in and additional lists plus the window's own names. What the
 * window and options decide is computed once for a run of windows with the same own names (in the
 * same order) and the same additional keys, checked every time, so a different window never gets
 * another's list; only `key in global` is asked per window.
 */
function windowKeys(
  global: Loose,
  win: Loose,
  additionalKeys: readonly string[],
  own: boolean,
): Set<string> {
  const names = Object.getOwnPropertyNames(win)
  let found = last
  if (
    found === undefined ||
    found.own !== own ||
    !sameStrings(found.names, names) ||
    !sameStrings(found.additional, additionalKeys)
  ) {
    found = computeCandidates(names, additionalKeys, own)
    last = found
  }
  const { keys: candidates, listed } = found
  const keys = new Set<string>()
  for (let at = 0; at < candidates.length; at++) {
    const key = candidates[at] as string
    if (listed[at] === true || !(key in global)) keys.add(key)
  }
  return keys
}

/**
 * Defines the window's properties on `global` as write-through accessors and makes the global
 * stand in for the window. Returns what is needed to put the global back.
 * @public
 */
export function populateGlobal(
  global: object,
  win: object,
  options: PopulateOptions = {},
): Populated {
  const target = global as Loose
  const source = win as Loose
  const {
    bindFunctions = false,
    keepStatics = false,
    selfReferences = true,
    selfReferenceAccessors = false,
    nodeInternalKeys,
    replaceableAccessors = false,
  } = options
  const internalKeys: ReadonlySet<string> | undefined =
    nodeInternalKeys === undefined || nodeInternalKeys.length === 0
      ? undefined
      : new Set(nodeInternalKeys)
  const keys = windowKeys(
    target,
    source,
    options.additionalKeys ?? [],
    options.ownKeysOnly === true,
  )
  const originals = new Map<string | symbol, PropertyDescriptor>()
  const overrides = new Map<string | symbol, unknown>()
  /**
   * Each copied key's getter, as defined, in the order of `keys`. A list, not a map by key: this
   * runs for every key of every file, and only `covers` (a worker that watches external loads)
   * ever looks one up, so `gettersByKey` makes the map on that first call.
   */
  const defined: (() => unknown)[] = []
  let getters: ReadonlyMap<string, () => unknown> | undefined
  const gettersByKey = (): ReadonlyMap<string, () => unknown> => {
    if (getters === undefined) {
      const byKey = new Map<string, () => unknown>()
      let at = 0
      for (const key of keys) {
        const get = defined[at++]
        if (get === undefined) break
        byKey.set(key, get)
      }
      getters = byKey
    }
    return getters
  }
  // `watch`'s listener. One check per access when nobody listens: the accessors exist anyway, so
  // a watcher hears their reads without redefining a key (`GlobalReadWatch`).
  let onRead: (() => void) | null = null

  const capture = (key: string): void => {
    if (!Object.hasOwn(target, key)) return
    // The descriptor, not the value: reading a native lazy getter such as Node's `localStorage`
    // can warn.
    const descriptor = Object.getOwnPropertyDescriptor(target, key)
    if (descriptor !== undefined) originals.set(key, descriptor)
  }

  for (const key of keys) {
    const member = source[key]
    const bound =
      bindFunctions &&
      typeof member === 'function' &&
      !isClassLikeName(key) &&
      !(keepStatics && hasStatics(member))
        ? (member as (...args: unknown[]) => unknown).bind(win)
        : undefined
    // Vitest captures only a listed key that exists; every own key about to be redefined is the
    // same for those and exact for the rest.
    capture(key)
    const node =
      internalKeys?.has(key) === true ? nodeValueOf(originals.get(key), target, member) : undefined
    // The window's own getter, read live, for a key whose setter may replace the property.
    const windowGet = replaceableAccessors ? ownAccessorGetter(win, key) : undefined
    const get = (): unknown => {
      if (onRead !== null) onRead()
      if (node !== undefined && readByNodeInternals(get)) return node.value
      if (overrides.has(key)) return overrides.get(key)
      if (bound !== undefined) return bound
      if (windowGet !== undefined) return Reflect.apply(windowGet, win, [])
      return source[key]
    }
    defined.push(get)
    Object.defineProperty(target, key, {
      get,
      set(value: unknown) {
        if (onRead !== null) onRead()
        // Propagate to the window, which can change how its other APIs behave
        // (`innerWidth` and `matchMedia`).
        source[key] = value
        if (windowGet !== undefined) {
          // A setter that replaced the window's property with the value: the global's becomes
          // the same plain value, and the getter above, if a test defines it again, reads the
          // window's own getter, live.
          const after = Object.getOwnPropertyDescriptor(win, key)
          if (after !== undefined && 'value' in after) {
            Object.defineProperty(target, key, { ...after, configurable: true })
            return
          }
        }
        overrides.set(key, value)
      },
      configurable: true,
    })
  }

  if (selfReferences) {
    if ('global' in target) capture('global')
    // The global itself, as one getter for the four names and `document.defaultView`.
    const reference = (): object => target
    for (const key of SKIP_KEYS) {
      capture(key)
      const own = selfReferenceAccessors ? Object.getOwnPropertyDescriptor(win, key) : undefined
      if (own?.get === undefined) {
        target[key] = target
        continue
      }
      // Enumerable as the window's are (jsdom 20 through 31 all are), configurable always.
      Object.defineProperty(target, key, {
        get: reference,
        ...(own.set === undefined
          ? {}
          : {
              set(value: unknown) {
                Object.defineProperty(target, key, {
                  value,
                  writable: true,
                  enumerable: true,
                  configurable: true,
                })
              },
            }),
        enumerable: true,
        configurable: true,
      })
    }
    if (target.global !== undefined) target.global = target

    // `document.defaultView` must be the same global context. The document belongs to the window,
    // which is closed afterwards, so it needs no restore.
    const document = target.document as object | undefined
    if (document !== undefined && (document as { defaultView?: unknown }).defaultView) {
      Object.defineProperty(document, 'defaultView', {
        get: reference,
        enumerable: true,
        configurable: true,
      })
    }

    for (const key of SKIP_KEYS) keys.add(key)
  }

  return {
    keys,
    originals,
    covers(key, descriptor) {
      const get = descriptor.get
      return get !== undefined && gettersByKey().get(key) === get
    },
    watch(listener) {
      onRead = listener
      return () => {
        if (onRead === listener) onRead = null
      }
    },
    restore() {
      for (const key of keys) delete target[key]
      for (const [key, descriptor] of originals) Object.defineProperty(target, key, descriptor)
    },
  }
}
