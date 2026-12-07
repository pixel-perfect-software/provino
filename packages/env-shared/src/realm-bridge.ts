// `orchestrator.windowIntrinsics: 'worker'`: a window's DOM classes end in the worker's own
// `Object.prototype` and `Error.prototype`, so `document.createElement('div') instanceof Object`
// and `new DOMException() instanceof Error` hold in test code that runs in the worker's realm, as
// they do in Jest, where the test runs inside the window.
//
// jsdom (26 to 31) builds its interface classes in its own module realm, which is the worker's, and
// links two roots to the window's built-ins when the window is a vm context (`runScripts`):
// `EventTarget.prototype` to the window's `Object.prototype` (`browser/Window.js` in 26,
// `living/interfaces.js` in 30) and `DOMException.prototype` to its `Error.prototype`
// (`living/interfaces.js`). Every other class descends from `EventTarget` or stands alone, so
// those two are the only roots. jsdom keeps the classes it instantiates in a per-window registry,
// `window[Symbol.for("[webidl2js] constructor registry")]` (`initCtorRegistry` in
// `living/generated/utils.js` in 26, `generated/idl/utils.js` in 30), whose `EventTarget` and
// `DOMException` entries are the classes behind every node and every thrown `DOMException`, even
// when an environment replaced `window.EventTarget` or `window.DOMException`. Every class a window
// builds is its own, so a re-link reaches no other file's window.

const REGISTRY = Symbol.for('[webidl2js] constructor registry')

/** An own data property's value; an accessor is never called (reading one can warn or throw). */
function dataValue(target: object, key: string | symbol): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(target, key)
  return descriptor !== undefined && 'value' in descriptor ? descriptor.value : undefined
}

/** A function's own `prototype` object, read as data. */
function prototypeOf(member: unknown): object | undefined {
  if (typeof member !== 'function') return undefined
  const prototype = dataValue(member, 'prototype')
  return typeof prototype === 'object' && prototype !== null ? prototype : undefined
}

/**
 * Re-links the two prototype roots a jsdom window shares with its own realm's built-ins to
 * `global`'s: the registry's `EventTarget` to `Object` and its `DOMException` to `Error`. A pair
 * is linked only when the class's prototype ends in the window's own built-in prototype and not the
 * worker's. The window's other built-ins (`Array`, `TypeError`) are left as they are, so code jsdom
 * runs inside the window keeps them. A window with no registry (not jsdom, or no `runScripts`), or
 * whose built-ins are `global`'s already, changes nothing. Only descriptors are read, never a
 * getter. Returns the registry names whose `prototype` was re-linked.
 * @public
 */
export function linkWindowRoots(global: object, win: object): readonly string[] {
  const registry = dataValue(win, REGISTRY)
  if (typeof registry !== 'object' || registry === null) return []
  const pairs: readonly (readonly [string, string])[] = [
    ['EventTarget', 'Object'],
    ['DOMException', 'Error'],
  ]
  const linked: string[] = []
  for (const [name, builtin] of pairs) {
    const prototype = prototypeOf(dataValue(registry, name))
    const windowRoot = prototypeOf(dataValue(win, builtin))
    const ownRoot = prototypeOf(dataValue(global, builtin))
    if (
      prototype === undefined ||
      windowRoot === undefined ||
      ownRoot === undefined ||
      windowRoot === ownRoot ||
      Object.getPrototypeOf(prototype) !== windowRoot
    ) {
      continue
    }
    if (Reflect.setPrototypeOf(prototype, ownRoot)) linked.push(name)
  }
  return linked
}

/**
 * The window's own implementation symbol: the one own symbol of the window whose description is
 * `impl` (webidl2js's `Symbol("impl")`, one per jsdom copy, never registered). `undefined` when
 * the window has none or several.
 */
function implSymbolOf(win: object): symbol | undefined {
  const found = Object.getOwnPropertySymbols(win).filter((key) => key.description === 'impl')
  return found.length === 1 ? found[0] : undefined
}

/**
 * Gives `global` the window's own implementation symbol, as a non-enumerable, configurable getter
 * that reads the window's, so jsdom takes the global for the window where it checks a value is
 * one: a UI event's `view` (`new MouseEvent('click', { view: window })` in a test whose `window`
 * is the global; jsdom's `isWindow` in `living/events/UIEvent-impl.js` follows the symbol to the
 * window's implementation and back). In Jest the test's global is the window, so the check passes
 * there. A window with no such symbol, or a global that has it already, changes nothing. Undone by
 * the caller's restore of the global, which deletes the key. Returns whether it was defined.
 * @public
 */
export function linkWindowImpl(global: object, win: object): boolean {
  const symbol = implSymbolOf(win)
  if (symbol === undefined || Object.hasOwn(global, symbol)) return false
  return Reflect.defineProperty(global, symbol, {
    get: (): unknown => Reflect.get(win, symbol),
    enumerable: false,
    configurable: true,
  })
}

/** Whether `key` can be defined on `target`: it has no own property of its own, or a configurable one. */
function replaceable(target: object, key: string | symbol): boolean {
  const descriptor = Object.getOwnPropertyDescriptor(target, key)
  return descriptor === undefined || descriptor.configurable === true
}

/**
 * Gives `global` the window's own `constructor` and `Symbol.toStringTag`, as non-enumerable,
 * writable, configurable data properties, so the global reads as the window: `globalThis.constructor`
 * is the window's `Window` (what pretty-format names it by, so a failing matcher prints
 * `[Window]`, and what a deep-copy helper recognises a window by), and
 * `Object.prototype.toString.call(globalThis)` is `[object Window]`. In Jest the test runs inside
 * the window and reads both through the prototype chain; the worker's global keeps Node's chain
 * (its own globals hang off it), so the two are own properties instead and `globalThis instanceof
 * Window` stays false. Node's own global already has a `Symbol.toStringTag` (`global`), which this
 * replaces. A window with no function `constructor` or no string tag, or a global whose own key is
 * not configurable, changes nothing for that key. Undone by the caller's restore of the global,
 * which puts back or deletes the keys. Returns the keys it defined (`constructor`, `Symbol.toStringTag`).
 * @public
 */
export function linkWindowIdentity(global: object, win: object): readonly string[] {
  const linked: string[] = []
  const ctor: unknown = Reflect.get(win, 'constructor')
  if (typeof ctor === 'function' && replaceable(global, 'constructor')) {
    const defined = Reflect.defineProperty(global, 'constructor', {
      value: ctor,
      writable: true,
      enumerable: false,
      configurable: true,
    })
    if (defined) linked.push('constructor')
  }
  const tag: unknown = Reflect.get(win, Symbol.toStringTag)
  if (typeof tag === 'string' && replaceable(global, Symbol.toStringTag)) {
    const defined = Reflect.defineProperty(global, Symbol.toStringTag, {
      value: tag,
      writable: false,
      enumerable: false,
      configurable: true,
    })
    if (defined) linked.push('Symbol.toStringTag')
  }
  return linked
}

const WRAPPED = Symbol.for('provino.toJSONLinked')

/** Whether `value` is a plain object or array of the window's realm, which the worker's code isn't. */
function inWindowRealm(
  value: object,
  windowObject: object,
  windowArray: object | undefined,
): boolean {
  const prototype = Object.getPrototypeOf(value)
  return prototype === windowObject || (windowArray !== undefined && prototype === windowArray)
}

/** A copy of `value` whose plain objects and arrays are `global`'s own; other values as they are. */
function intoWorkerRealm(
  value: unknown,
  windowObject: object,
  windowArray: object | undefined,
  seen: Map<object, unknown>,
): unknown {
  if (typeof value !== 'object' || value === null) return value
  if (!inWindowRealm(value, windowObject, windowArray)) return value
  const known = seen.get(value)
  if (known !== undefined) return known
  if (Array.isArray(value)) {
    const copy: unknown[] = []
    seen.set(value, copy)
    for (const item of value) copy.push(intoWorkerRealm(item, windowObject, windowArray, seen))
    return copy
  }
  const copy: Record<string, unknown> = {}
  seen.set(value, copy)
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor === undefined || !descriptor.enumerable || !('value' in descriptor)) continue
    Object.defineProperty(copy, key, {
      value: intoWorkerRealm(descriptor.value, windowObject, windowArray, seen),
      writable: true,
      enumerable: true,
      configurable: true,
    })
  }
  return copy
}

/**
 * Makes each `toJSON` of a jsdom window's interfaces answer in the worker's realm. jsdom 31 builds
 * the object `DOMRectReadOnly.prototype.toJSON()` and `Performance.prototype.toJSON()` return in
 * the window's realm (26 to 30: the worker's), so a test running in the worker gets an object that
 * is no `Object` and fails `toStrictEqual` against a literal, where in Jest (the test runs inside
 * the window) it passes. Every own `toJSON` of an interface in jsdom's constructor registry is
 * replaced, in place on the window's prototype, by a function that calls the original and copies
 * a result whose prototype is the window's `Object.prototype` or `Array.prototype` (nested plain
 * objects and arrays too) into `global`'s own. Decided by what the result is, not by a version: on
 * a jsdom whose results are already the worker's the wrapper returns them untouched, and a string
 * (`URL`) or a window with no registry, or one that shares `global`'s built-ins, is left alone.
 * Each window builds its own prototypes, so no other file's window is reached. Returns the registry
 * names it wrapped (none the second time).
 * @public
 */
export function linkWindowToJSON(global: object, win: object): readonly string[] {
  const registry = dataValue(win, REGISTRY)
  if (typeof registry !== 'object' || registry === null) return []
  const windowObject = prototypeOf(dataValue(win, 'Object'))
  const ownObject = prototypeOf(dataValue(global, 'Object'))
  if (windowObject === undefined || ownObject === undefined || windowObject === ownObject) return []
  const windowArray = prototypeOf(dataValue(win, 'Array'))
  const wrapped: string[] = []
  for (const name of Object.getOwnPropertyNames(registry)) {
    const prototype = prototypeOf(dataValue(registry, name))
    if (prototype === undefined) continue
    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'toJSON')
    const original: unknown =
      descriptor !== undefined && 'value' in descriptor ? descriptor.value : undefined
    if (
      typeof original !== 'function' ||
      WRAPPED in original ||
      descriptor?.configurable !== true
    ) {
      continue
    }
    const link = {
      toJSON(this: unknown, ...args: unknown[]): unknown {
        const result: unknown = Reflect.apply(original, this, args)
        return intoWorkerRealm(result, windowObject, windowArray, new Map())
      },
    }.toJSON
    Object.defineProperty(link, WRAPPED, { value: true })
    Object.defineProperty(link, 'length', { value: original.length })
    Object.defineProperty(prototype, 'toJSON', { ...descriptor, value: link })
    wrapped.push(name)
  }
  return wrapped
}
