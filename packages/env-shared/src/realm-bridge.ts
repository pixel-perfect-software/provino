// `orchestrator.windowIntrinsics: 'worker'`: a window's DOM classes end in the worker's own
// `Object.prototype` and `Error.prototype`, so `document.createElement('div') instanceof Object` and
// `new DOMException() instanceof Error` hold in test code that runs in the worker's realm, as they
// do in Jest, where the test runs inside the window. jsdom (26 to 30) builds its interface classes
// in its own module realm, which is the worker's, and links two roots to the window's built-ins
// when the window is a vm context (`runScripts`): `EventTarget.prototype` to the window's
// `Object.prototype` (`browser/Window.js`) and `DOMException.prototype` to its `Error.prototype`
// (`living/interfaces.js`). Every class a window installs is its own, so a re-link reaches no other
// file's window.

type Members = Readonly<Record<string, unknown>>

/** A data property's value; an accessor is never called (reading one can warn or throw). */
function dataValue(target: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(target, key)
  return descriptor !== undefined && 'value' in descriptor
    ? (descriptor as Members).value
    : undefined
}

/** A function's own `prototype` object, read as data. */
function prototypeOf(member: unknown): object | undefined {
  if (typeof member !== 'function') return undefined
  const prototype = dataValue(member, 'prototype')
  return typeof prototype === 'object' && prototype !== null ? prototype : undefined
}

/** Whether `member` is a function of the realm whose `Function.prototype` is `functionPrototype`. */
function ofRealm(member: object, functionPrototype: object): boolean {
  for (let at = Object.getPrototypeOf(member); at !== null; at = Object.getPrototypeOf(at)) {
    if (at === functionPrototype) return true
  }
  return false
}

/**
 * Re-links the prototype roots a window shares with its own realm's built-ins to `global`'s: every
 * own data member of `win` that is a function from outside the window's realm, and whose
 * `prototype`'s parent is the window's `Object.prototype` or `Error.prototype`, gets
 * `global`'s instead. The window's own built-ins (`Array`, `TypeError`) are left as they are,
 * so code jsdom runs inside the window keeps them. A window whose built-ins are `global`'s already
 * (jsdom without `runScripts`, happy-dom's `GlobalWindow`) changes nothing. Only descriptors
 * are read, never a getter. Returns the keys whose `prototype` was re-linked.
 * @public
 */
export function linkWindowRoots(global: object, win: object): readonly string[] {
  const windowObject = dataValue(win, 'Object')
  const windowObjectPrototype = prototypeOf(windowObject)
  const windowErrorPrototype = prototypeOf(dataValue(win, 'Error'))
  const ownObjectPrototype = prototypeOf(dataValue(global, 'Object'))
  const ownErrorPrototype = prototypeOf(dataValue(global, 'Error'))
  if (
    typeof windowObject !== 'function' ||
    windowObjectPrototype === undefined ||
    ownObjectPrototype === undefined ||
    windowObjectPrototype === ownObjectPrototype
  ) {
    return []
  }
  const roots = new Map<object, object>([[windowObjectPrototype, ownObjectPrototype]])
  if (windowErrorPrototype !== undefined && ownErrorPrototype !== undefined) {
    roots.set(windowErrorPrototype, ownErrorPrototype)
  }
  const windowFunctionPrototype: object = Object.getPrototypeOf(windowObject)
  const linked: string[] = []
  for (const key of Object.getOwnPropertyNames(win)) {
    const member = dataValue(win, key)
    const prototype = prototypeOf(member)
    if (prototype === undefined) continue
    const root = roots.get(Object.getPrototypeOf(prototype))
    if (root === undefined || ofRealm(member as object, windowFunctionPrototype)) continue
    if (Reflect.setPrototypeOf(prototype, root)) linked.push(key)
  }
  return linked
}
