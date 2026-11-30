// `orchestrator.windowIntrinsics: 'worker'`: a window's DOM classes end in the worker's own
// `Object.prototype` and `Error.prototype`, so `document.createElement('div') instanceof Object`
// and `new DOMException() instanceof Error` hold in test code that runs in the worker's realm, as
// they do in Jest, where the test runs inside the window.
//
// jsdom (26 to 30) builds its interface classes in its own module realm, which is the worker's, and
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
