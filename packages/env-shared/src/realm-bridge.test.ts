// `linkWindowRoots`: a jsdom window's two roots that end in the window's own built-ins end in the
// worker's after the call; the window's built-ins, other windows and windows that share the
// worker's built-ins are left alone, and no getter is read.
import { createContext, runInContext } from 'node:vm'
import { GlobalWindow } from 'happy-dom'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'provino'
import {
  linkWindowIdentity,
  linkWindowImpl,
  linkWindowRoots,
  linkWindowToJSON,
} from './realm-bridge.ts'
import { snapshotProperties } from './restore.ts'

type Loose = Record<string, unknown>

function scriptedWindow(): JSDOM['window'] {
  return new JSDOM('<!DOCTYPE html>', { runScripts: 'dangerously' }).window
}

describe('linkWindowRoots', () => {
  it("roots a jsdom window's nodes and DOMException in the worker's Object and Error", () => {
    const win = scriptedWindow()
    try {
      expect(win.document.createElement('div') instanceof Object).toBe(false)
      expect(new win.DOMException('x') instanceof Error).toBe(false)
      expect([...linkWindowRoots(globalThis, win)].sort()).toEqual(['DOMException', 'EventTarget'])
      expect(win.document.createElement('div') instanceof Object).toBe(true)
      expect(win.document instanceof Object).toBe(true)
      expect(new win.Event('x') instanceof Object).toBe(true)
      expect(new win.DOMException('x') instanceof Error).toBe(true)
      expect(Object.getPrototypeOf(win.EventTarget.prototype)).toBe(Object.prototype)
    } finally {
      win.close()
    }
  })

  it("leaves the window's own built-ins, so code inside the window keeps them", () => {
    const win = scriptedWindow()
    try {
      linkWindowRoots(globalThis, win)
      const own = win as unknown as Loose & { Object: ObjectConstructor; Array: ArrayConstructor }
      expect(Object.getPrototypeOf(own.Array.prototype)).toBe(own.Object.prototype)
      expect(Object.getPrototypeOf(win.TypeError.prototype)).toBe(win.Error.prototype)
      expect(win.eval('[] instanceof Object')).toBe(true)
      // The limit: the window's own code sees a node rooted in the worker's `Object`.
      expect(win.eval("document.createElement('div') instanceof Object")).toBe(false)
    } finally {
      win.close()
    }
  })

  it('reaches no other window, and is idempotent', () => {
    const first = scriptedWindow()
    const second = scriptedWindow()
    try {
      linkWindowRoots(globalThis, first)
      expect(linkWindowRoots(globalThis, first)).toEqual([])
      const secondObject = (second as unknown as { Object: ObjectConstructor }).Object
      expect(Object.getPrototypeOf(second.EventTarget.prototype)).toBe(secondObject.prototype)
      expect(second.document.createElement('div') instanceof Object).toBe(false)
    } finally {
      first.close()
      second.close()
    }
  })

  it("changes nothing for a window whose built-ins are the worker's", () => {
    const plain = new JSDOM('<!DOCTYPE html>').window
    const happy = new GlobalWindow()
    try {
      expect(linkWindowRoots(globalThis, plain)).toEqual([])
      expect(plain.document.createElement('div') instanceof Object).toBe(true)
      expect(linkWindowRoots(globalThis, happy)).toEqual([])
    } finally {
      plain.close()
      void happy.happyDOM.close()
    }
  })

  it('reads descriptors only, never a getter', () => {
    const win = scriptedWindow()
    try {
      Object.defineProperty(win, 'localStorage', {
        get() {
          throw new Error('a getter must not be read')
        },
        configurable: true,
      })
      expect([...linkWindowRoots(globalThis, win)].sort()).toEqual(['DOMException', 'EventTarget'])
    } finally {
      win.close()
    }
  })

  it('links through the registry when an environment replaced window.EventTarget and DOMException', () => {
    const win = scriptedWindow()
    try {
      Object.defineProperty(win, 'EventTarget', { value: EventTarget, configurable: true })
      Object.defineProperty(win, 'DOMException', { value: DOMException, configurable: true })
      expect([...linkWindowRoots(globalThis, win)].sort()).toEqual(['DOMException', 'EventTarget'])
      expect(win.document.createElement('div') instanceof Object).toBe(true)
      expect(win.document.createElement('div') instanceof EventTarget).toBe(false)
    } finally {
      win.close()
    }
  })

  it('changes nothing without a constructor registry', () => {
    const bare = runInContext('globalThis', createContext({})) as Loose
    expect(linkWindowRoots(globalThis, bare)).toEqual([])
    expect(linkWindowRoots(globalThis, {})).toEqual([])
  })
})

/** A window whose `Object`/`Array` are another realm's, with one registered interface whose `toJSON` answers in it. */
function windowRealmStandIn(): { win: object; Rect: new () => { toJSON(): unknown } } {
  const context = createContext({})
  const make = runInContext(
    '(() => ({ a: 1, list: [{ b: 2 }, 3], nested: { c: { d: 4 } } }))',
    context,
  ) as () => unknown
  class Rect {
    toJSON(): unknown {
      return make()
    }
  }
  const registry = { Rect, Plain: class {} }
  const win = {
    Object: runInContext('Object', context),
    Array: runInContext('Array', context),
    [Symbol.for('[webidl2js] constructor registry')]: registry,
  }
  return { win, Rect }
}

describe('linkWindowToJSON', () => {
  it("copies a window-realm result, nested objects and arrays included, into the worker's", () => {
    const { win, Rect } = windowRealmStandIn()
    const before = new Rect().toJSON() as { a: number }
    expect(before instanceof Object).toBe(false)
    expect(linkWindowToJSON(globalThis, win)).toEqual(['Rect'])
    const after = new Rect().toJSON()
    expect(after instanceof Object).toBe(true)
    expect(Object.getPrototypeOf(after)).toBe(Object.prototype)
    expect(after).toStrictEqual({
      a: 1,
      list: [{ b: 2 }, 3],
      nested: { c: { d: 4 } },
    })
    expect(Array.isArray((after as { list: unknown }).list)).toBe(true)
    expect(Object.getPrototypeOf((after as { list: unknown[] }).list)).toBe(Array.prototype)
  })

  it('is idempotent and changes nothing on a window sharing the global built-ins', () => {
    const { win } = windowRealmStandIn()
    expect(linkWindowToJSON(globalThis, win)).toEqual(['Rect'])
    expect(linkWindowToJSON(globalThis, win)).toEqual([])
    const shared = { Object, Array, [Symbol.for('[webidl2js] constructor registry')]: {} }
    expect(linkWindowToJSON(globalThis, shared)).toEqual([])
    expect(linkWindowToJSON(globalThis, {})).toEqual([])
    expect(linkWindowToJSON(globalThis, new GlobalWindow())).toEqual([])
  })

  it("leaves a result that is already the worker's as it is", () => {
    const own = { x: 1 }
    class Rect {
      toJSON(): unknown {
        return own
      }
    }
    const { win } = windowRealmStandIn()
    const registry = (win as Record<symbol, Record<string, unknown>>)[
      Symbol.for('[webidl2js] constructor registry')
    ] as Record<string, unknown>
    registry.Rect = Rect
    linkWindowToJSON(globalThis, win)
    expect(new Rect().toJSON()).toBe(own)
  })
})

describe('linkWindowImpl', () => {
  const freshGlobal = (): object => runInContext('globalThis', createContext({})) as object
  /** A window as jsdom 26 builds one: its implementation behind an own, unregistered symbol. */
  const implWindow = (): { win: object; impl: object; symbol: symbol } => {
    const symbol = Symbol('impl')
    const impl = { kind: 'window impl' }
    const win = { [symbol]: impl, [Symbol.for('[webidl2js] constructor registry')]: {} }
    return { win, impl, symbol }
  }

  it("defines one non-enumerable, configurable getter for the window's own impl symbol, once", () => {
    const { win, impl, symbol } = implWindow()
    const global = freshGlobal()
    expect(linkWindowImpl(global, win)).toBe(true)
    const descriptor = Object.getOwnPropertyDescriptor(global, symbol)
    expect(descriptor?.enumerable).toBe(false)
    expect(descriptor?.configurable).toBe(true)
    expect(typeof descriptor?.get).toBe('function')
    expect(Reflect.get(global, symbol)).toBe(impl)
    expect(linkWindowImpl(global, win)).toBe(false)
  })

  it("is undone by the snapshot's restore, which leaves nothing behind", () => {
    const { win } = implWindow()
    const global = freshGlobal()
    const keys = Reflect.ownKeys(global)
    const snapshot = snapshotProperties(global)
    expect(linkWindowImpl(global, win)).toBe(true)
    expect(snapshot.restore()).toEqual([])
    expect(Reflect.ownKeys(global)).toEqual(keys)
  })

  it('changes nothing for a window with no impl symbol, or with two', () => {
    // jsdom 30 keeps no impl symbol on its window, happy-dom has none either.
    const dom = new JSDOM('<!DOCTYPE html>')
    const happy = new GlobalWindow()
    const twice = { [Symbol('impl')]: {}, [Symbol('impl')]: {} }
    const global = freshGlobal()
    try {
      const keys = Reflect.ownKeys(global)
      for (const win of [dom.window, happy, twice]) expect(linkWindowImpl(global, win)).toBe(false)
      expect(Reflect.ownKeys(global)).toEqual(keys)
    } finally {
      dom.window.close()
      void happy.happyDOM.close()
    }
  })
})

describe('linkWindowIdentity', () => {
  it("gives a plain global the window's constructor and tag as own, non-enumerable properties", () => {
    const win = new JSDOM('<!DOCTYPE html>').window
    const target: Loose = {}
    try {
      expect(linkWindowIdentity(target, win)).toEqual(['constructor', 'Symbol.toStringTag'])
      expect(target.constructor).toBe(win.constructor)
      expect((target.constructor as { name: string }).name).toBe('Window')
      expect(Object.prototype.toString.call(target)).toBe('[object Window]')
      expect(Object.keys(target)).toEqual([])
      expect(Reflect.ownKeys(target)).toEqual(['constructor', Symbol.toStringTag])
      // Not a prototype swap: the global is still no instance of Window.
      expect(target instanceof (win as unknown as { Window: typeof Object }).Window).toBe(false)
    } finally {
      win.close()
    }
  })

  it('keeps an assignment to constructor and is undone by the global restore', () => {
    const win = new JSDOM('<!DOCTYPE html>').window
    const target: Loose = { kept: 1 }
    try {
      const snapshot = snapshotProperties(target)
      linkWindowIdentity(target, win)
      Reflect.set(target, 'constructor', 5)
      expect(Reflect.get(target, 'constructor')).toBe(5)
      expect(snapshot.restore()).toEqual([])
      expect(Reflect.ownKeys(target)).toEqual(['kept'])
      expect(target.constructor).toBe(Object)
      expect(Object.prototype.toString.call(target)).toBe('[object Object]')
    } finally {
      win.close()
    }
  })

  it('replaces a configurable own key and leaves one that is not configurable', () => {
    const win = new JSDOM('<!DOCTYPE html>').window
    const own = class Own {}
    const target: Loose = {}
    Object.defineProperty(target, 'constructor', { value: own, configurable: false })
    Object.defineProperty(target, Symbol.toStringTag, { value: 'global', configurable: true })
    try {
      expect(linkWindowIdentity(target, win)).toEqual(['Symbol.toStringTag'])
      expect(target.constructor).toBe(own)
      expect(Object.prototype.toString.call(target)).toBe('[object Window]')
    } finally {
      win.close()
    }
  })

  it('changes nothing for a window that has neither', () => {
    const target: Loose = Object.create(null) as Loose
    expect(linkWindowIdentity(target, Object.create(null))).toEqual([])
    expect(
      linkWindowIdentity(target, { constructor: 1, [Symbol.toStringTag]: 2 } as unknown as object),
    ).toEqual([])
    expect(Reflect.ownKeys(target)).toEqual([])
  })

  it("is the same for happy-dom's window", () => {
    const happy = new GlobalWindow()
    const target: Loose = {}
    try {
      expect(linkWindowIdentity(target, happy)).toContain('constructor')
      expect(target.constructor).toBe(happy.constructor)
    } finally {
      void happy.happyDOM.close()
    }
  })
})
