// T8.2: a jsdom window and a happy-dom `GlobalWindow` are populated onto a fresh vm global; after
// `restore`, the global's own names and every original descriptor are what they were.
import assert from 'node:assert/strict'
import { createContext, runInContext } from 'node:vm'
import { GlobalWindow } from 'happy-dom'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'provino'
import { callerFileName } from './caller.ts'
import { populateGlobal, windowKeyComputations } from './populate.ts'

type Loose = Record<string | symbol, unknown>

/** A fresh vm global with a few names a DOM populates over, as data, accessors and a symbol. */
function freshGlobal(): Loose {
  const context = createContext({})
  const global = runInContext('globalThis', context) as Loose
  runInContext(
    `
    globalThis.Event = class Event { static original = true }
    globalThis.addEventListener = function original() {}
    Object.defineProperty(globalThis, 'localStorage', {
      get() { throw new Error('a native lazy getter must not be read') },
      configurable: true,
      enumerable: false,
    })
    globalThis.global = globalThis
    globalThis[Symbol.for('provino.test')] = 1
    `,
    context,
  )
  return global
}

function snapshot(global: Loose): {
  names: string[]
  symbols: symbol[]
  descriptors: Map<string | symbol, PropertyDescriptor>
} {
  const names = Object.getOwnPropertyNames(global)
  const symbols = Object.getOwnPropertySymbols(global)
  const descriptors = new Map<string | symbol, PropertyDescriptor>()
  for (const key of [...names, ...symbols]) {
    const descriptor = Object.getOwnPropertyDescriptor(global, key)
    if (descriptor !== undefined) descriptors.set(key, descriptor)
  }
  return { names, symbols, descriptors }
}

function windows(): readonly [string, () => { win: object; close: () => void }][] {
  return [
    [
      'jsdom',
      () => {
        const dom = new JSDOM('<!DOCTYPE html><p id="x">hi</p>', { url: 'http://localhost:3000' })
        return { win: dom.window, close: () => dom.window.close() }
      },
    ],
    [
      'happy-dom',
      () => {
        const win = new GlobalWindow({ url: 'http://localhost:3000' })
        win.document.body.innerHTML = '<p id="x">hi</p>'
        return { win, close: () => void win.happyDOM.close() }
      },
    ],
  ]
}

for (const [name, make] of windows()) {
  describe(`a ${name} window`, () => {
    for (const bindFunctions of [false, true]) {
      it(`restores the global exactly (bindFunctions: ${bindFunctions})`, () => {
        const global = freshGlobal()
        const before = snapshot(global)
        const { win, close } = make()
        const populated = populateGlobal(global, win, { bindFunctions })

        // It stands in for the window.
        assert.equal(global.window, global)
        assert.equal(global.self, global)
        assert.equal(global.top, global)
        assert.equal(global.parent, global)
        assert.ok(populated.keys.has('document'))
        const document = global.document as { getElementById(id: string): { textContent: string } }
        assert.equal(document.getElementById('x').textContent, 'hi')
        assert.equal((global.document as { defaultView: unknown }).defaultView, global)
        // The listed key that existed is now the window's, and a write goes through to the window.
        assert.notEqual(global.Event, before.descriptors.get('Event')?.value)
        global.innerWidth = 321
        assert.equal((win as { innerWidth: number }).innerWidth, 321)
        assert.equal(global.innerWidth, 321)

        populated.restore()
        close()
        const after = snapshot(global)
        assert.deepEqual(new Set(after.names), new Set(before.names))
        assert.deepEqual(after.symbols, before.symbols)
        assert.deepStrictEqual(after.descriptors, before.descriptors)
      })
    }

    it('never reads a native lazy getter it replaces or restores', () => {
      const global = freshGlobal()
      const original = Object.getOwnPropertyDescriptor(global, 'localStorage')?.get
      assert.equal(typeof original, 'function')
      const { win, close } = make()
      // The getter throws when called, so a read here fails the test. From Node 26 a read of a vm
      // global's accessor from outside the context no longer calls the getter, so only Node 22
      // and 24 (CI) catch a read; the identity check below holds on every version.
      const populated = populateGlobal(global, win)
      populated.restore()
      close()
      assert.equal(Object.getOwnPropertyDescriptor(global, 'localStorage')?.get, original)
    })
  })
}

it('a key already on the global that is not in the built-in list stays, and is not captured', () => {
  const global = freshGlobal()
  global.mine = 1
  const { win, close } = windows()[0]?.[1]() ?? assert.fail()
  const populated = populateGlobal(global, win)
  assert.equal(global.mine, 1)
  assert.equal(populated.originals.has('mine'), false)
  populated.restore()
  close()
  assert.equal(global.mine, 1)
})

it('reports reads and writes of its accessors to one listener, and covers only keys it still holds', () => {
  const global = freshGlobal()
  const { win, close } = windows()[0]?.[1]() ?? assert.fail()
  const populated = populateGlobal(global, win)
  const descriptorOf = (key: string): PropertyDescriptor =>
    Object.getOwnPropertyDescriptor(global, key) ?? assert.fail(key)
  assert.equal(populated.covers('document', descriptorOf('document')), true)
  assert.equal(populated.covers('window', descriptorOf('window')), false, 'a data self-reference')
  let reads = 0
  const stop = populated.watch(() => {
    reads++
  })
  void global.document
  global.innerWidth = 10
  assert.equal(reads, 2)
  stop()
  void global.document
  assert.equal(reads, 2, 'nothing is heard once it stops')
  Object.defineProperty(global, 'document', { configurable: true, value: 'replaced' })
  assert.equal(populated.covers('document', descriptorOf('document')), false)
  populated.restore()
  close()
})

describe('ownKeysOnly', () => {
  /** A Node-like global that holds a jsdom window and its document as plain properties. */
  function nodeGlobalWithWindow(): { source: Loose; win: Loose } {
    const win = new JSDOM('<!doctype html>').window as unknown as Loose
    const source: Loose = { window: win, document: win.document, setImmediate, fetch }
    return { source, win }
  }

  it("copies the source's own names, its window as the value it holds, and no listed window key", () => {
    const global = freshGlobal()
    const before = snapshot(global)
    const { source, win } = nodeGlobalWithWindow()
    const populated = populateGlobal(global, source, { selfReferences: false, ownKeysOnly: true })
    try {
      expect(global.window).toBe(win)
      expect(global.window).not.toBe(global)
      expect((global.document as { defaultView: unknown }).defaultView).toBe(win)
      expect(typeof global.setImmediate).toBe('function')
      expect(Object.hasOwn(global, 'HTMLElement')).toBe(false)
      expect(Object.hasOwn(global, 'self')).toBe(false)
      // A name the list would take that the source lacks is left as the global holds it.
      expect((global.Event as { original?: boolean }).original).toBe(true)
    } finally {
      populated.restore()
      ;(win as unknown as { close(): void }).close()
    }
    assert.deepEqual(snapshot(global), before)
  })

  it("copies a listed name the source has over the global's own", () => {
    const global = freshGlobal()
    const before = snapshot(global)
    class FakeEvent {}
    const navigator = { userAgent: 'from-source' }
    const populated = populateGlobal(
      global,
      { Event: FakeEvent, navigator },
      { selfReferences: false, ownKeysOnly: true },
    )
    try {
      expect(global.Event).toBe(FakeEvent)
      expect(global.navigator).toBe(navigator)
    } finally {
      populated.restore()
    }
    // Key order aside: a key deleted and redefined moves to the end (`Populated.restore`).
    const after = snapshot(global)
    assert.deepEqual(new Set(after.names), new Set(before.names))
    assert.deepStrictEqual(after.descriptors, before.descriptors)
  })

  it('without the option copies the listed window keys and leaves the window out', () => {
    const global = freshGlobal()
    const { source, win } = nodeGlobalWithWindow()
    const populated = populateGlobal(global, source, { selfReferences: false })
    try {
      expect(Object.hasOwn(global, 'HTMLElement')).toBe(true)
      expect(Object.hasOwn(global, 'window')).toBe(false)
    } finally {
      populated.restore()
      ;(win as unknown as { close(): void }).close()
    }
  })
})

describe('keepStatics', () => {
  /** A window-like object: a plain function, and a lower-case key holding one with statics. */
  function staticWindow(): Loose {
    const win: Loose = {}
    win.plain = function plain(this: unknown) {
      return this
    }
    win.withStatics = Object.assign(function withStatics() {}, { keep: 1 })
    return win
  }

  it('binds a function with static members by default, which drops them', () => {
    const global = freshGlobal()
    const win = staticWindow()
    const populated = populateGlobal(global, win, {
      bindFunctions: true,
      additionalKeys: ['plain', 'withStatics'],
    })
    assert.equal((global.plain as () => unknown)(), win)
    assert.equal((global.withStatics as { keep?: number }).keep, undefined)
    populated.restore()
  })

  it('leaves it unbound with keepStatics, and still binds the plain function', () => {
    const global = freshGlobal()
    const win = staticWindow()
    const populated = populateGlobal(global, win, {
      bindFunctions: true,
      keepStatics: true,
      additionalKeys: ['plain', 'withStatics'],
    })
    assert.equal((global.plain as () => unknown)(), win)
    assert.equal((global.withStatics as { keep?: number }).keep, 1)
    populated.restore()
  })
})

describe('the key list', () => {
  /** A window-like kind: its own class, so its prototype is its own. */
  function kind(names: readonly string[]): () => object {
    class Win {}
    return () => {
      const win = new Win() as Loose
      for (const name of names) win[name] = 1
      return win
    }
  }

  it('is computed once for windows with the same own names, and again for other names', () => {
    const first = kind(['alpha', 'beta'])
    const second = kind(['alpha', 'gamma'])
    const before = windowKeyComputations.count
    for (const make of [first, first]) populateGlobal(freshGlobal(), make()).restore()
    assert.equal(windowKeyComputations.count - before, 1)
    populateGlobal(freshGlobal(), second()).restore()
    assert.equal(windowKeyComputations.count - before, 2)
  })

  it('misses when one kind of window has other own names or other options', () => {
    class Win {}
    const before = windowKeyComputations.count
    const a = new Win() as Loose
    a.one = 1
    const b = new Win() as Loose
    b.one = 1
    b.two = 2
    const populatedA = populateGlobal(freshGlobal(), a)
    const global = freshGlobal()
    const populatedB = populateGlobal(global, b)
    assert.deepEqual(
      [...populatedA.keys].filter((key) => key === 'one' || key === 'two'),
      ['one'],
    )
    assert.equal(populatedB.keys.has('two'), true)
    populateGlobal(freshGlobal(), b, { additionalKeys: ['three'] }).restore()
    assert.equal(windowKeyComputations.count - before, 3)
  })

  it('is computed once for two real jsdom windows, again for other names or other additional keys', () => {
    const open = (): object =>
      new JSDOM('', { url: 'http://localhost/' }).window as unknown as object
    const before = windowKeyComputations.count
    populateGlobal(freshGlobal(), open()).restore()
    populateGlobal(freshGlobal(), open()).restore()
    assert.equal(windowKeyComputations.count - before, 1)
    const other = open() as Loose
    other.extraName = 1
    populateGlobal(freshGlobal(), other).restore()
    assert.equal(windowKeyComputations.count - before, 2)
    populateGlobal(freshGlobal(), open(), { additionalKeys: ['more'] }).restore()
    assert.equal(windowKeyComputations.count - before, 3)
  })

  it('recomputes when a reused additionalKeys array was mutated between calls', () => {
    class Win {}
    const additional = ['one']
    const before = windowKeyComputations.count
    populateGlobal(freshGlobal(), new Win(), { additionalKeys: additional }).restore()
    additional.push('two')
    const populated = populateGlobal(freshGlobal(), new Win(), { additionalKeys: additional })
    assert.equal(windowKeyComputations.count - before, 2)
    assert.equal(populated.keys.has('two'), true)
    populated.restore()
  })

  it('still asks the global per window whether a key is on it', () => {
    class Win {}
    const win = new Win() as Loose
    win.mine = 1
    const withKey = freshGlobal()
    withKey.mine = 0
    assert.equal(populateGlobal(freshGlobal(), win).keys.has('mine'), true)
    assert.equal(populateGlobal(withKey, win).keys.has('mine'), false)
  })
})

describe('selfReferenceAccessors', () => {
  const KEYS = ['window', 'self', 'top', 'parent'] as const

  /** A window shaped as jsdom 26's: `window` and `top` non-configurable getters, `self` and `parent` replaceable. */
  function standIn(): object {
    const win: Loose = { document: { defaultView: {} } }
    const get = (): unknown => win
    for (const key of ['window', 'top'])
      Object.defineProperty(win, key, { get, enumerable: true, configurable: false })
    for (const key of ['self', 'parent']) {
      Object.defineProperty(win, key, {
        get,
        set(value: unknown) {
          Object.defineProperty(win, key, {
            value,
            writable: true,
            enumerable: true,
            configurable: true,
          })
        },
        enumerable: true,
        configurable: true,
      })
    }
    return win
  }

  for (const [name, make] of windows()) {
    for (const selfReferenceAccessors of [false, true]) {
      // An accessor wherever the window has one: jsdom's four, happy-dom's `self`, `top` and `parent`.
      const dataKey = (key: string): boolean =>
        !selfReferenceAccessors || (name === 'happy-dom' && key === 'window')
      it(`a ${name} window gives ${selfReferenceAccessors ? "the window's accessors" : 'data properties'} (selfReferenceAccessors: ${selfReferenceAccessors}), and restores`, () => {
        const global = freshGlobal()
        const before = snapshot(global)
        const { win, close } = make()
        try {
          const populated = populateGlobal(global, win, { selfReferenceAccessors })
          for (const key of KEYS) {
            const descriptor = Object.getOwnPropertyDescriptor(global, key)
            const accessor = !dataKey(key)
            assert.equal(descriptor?.get !== undefined, accessor, key)
            assert.equal(descriptor?.configurable, true, key)
            assert.equal(descriptor?.enumerable, true, key)
            assert.equal(global[key], global, key)
            if (accessor) {
              // A setter exactly where the window has one.
              const own = Object.getOwnPropertyDescriptor(win, key)
              assert.equal(descriptor?.set !== undefined, own?.set !== undefined, key)
            }
          }
          populated.restore()
          const after = snapshot(global)
          assert.deepEqual(new Set(after.names), new Set(before.names))
          assert.deepStrictEqual(after.descriptors, before.descriptors)
        } finally {
          close()
        }
      })
    }
  }

  it('a setter replaces the property with the value, as the window does', () => {
    const global = freshGlobal()
    populateGlobal(global, standIn(), { selfReferenceAccessors: true })
    for (const key of ['self', 'parent'] as const) {
      const value = {}
      global[key] = value
      assert.equal(global[key], value, key)
      const descriptor = Object.getOwnPropertyDescriptor(global, key)
      assert.deepEqual(
        { writable: descriptor?.writable, configurable: descriptor?.configurable },
        { writable: true, configurable: true },
        key,
      )
    }
    // No setter on the window's, so none here: an assignment is refused (a throw in strict code).
    // (A plain object stands in for the global here: a vm context's global ignores the refusal.)
    const plain: Loose = {}
    populateGlobal(plain, standIn(), { selfReferenceAccessors: true })
    for (const key of ['window', 'top'] as const) {
      assert.equal(Reflect.set(plain, key, {}), false, key)
      assert.equal(plain[key], plain, key)
    }
  })

  it('a window with non-configurable getters is spied on, restored exactly and populated again', () => {
    const global = freshGlobal()
    const before = snapshot(global)
    const win = standIn()
    const populated = populateGlobal(global, win, { selfReferenceAccessors: true })
    for (const key of KEYS) {
      const original = Object.getOwnPropertyDescriptor(global, key)
      const spy = { get: () => undefined, configurable: true, enumerable: true }
      Object.defineProperty(global, key, spy)
      assert.equal(global[key], undefined, key)
      Object.defineProperty(global, key, original ?? assert.fail(key))
      assert.equal(global[key], global, key)
    }
    populated.restore()
    assert.deepStrictEqual(snapshot(global).descriptors, before.descriptors)
    const again = populateGlobal(global, win, { selfReferenceAccessors: true })
    for (const key of KEYS) assert.equal(global[key], global, key)
    again.restore()
    assert.deepStrictEqual(snapshot(global).descriptors, before.descriptors)
  })
})

describe('replaceableAccessors', () => {
  type EventWindow = JSDOM['window']
  const withWindow = (run: (win: EventWindow, global: Loose) => void): void => {
    const dom = new JSDOM('<!DOCTYPE html><button>go</button>', { url: 'http://localhost:3000' })
    const global = freshGlobal()
    try {
      run(dom.window, global)
    } finally {
      dom.window.close()
    }
  }

  it("reads the window's live getter again once a test puts back the descriptor it saved", () => {
    withWindow((win, global) => {
      const before = snapshot(global)
      const populated = populateGlobal(global, win, { replaceableAccessors: true })
      const saved = Object.getOwnPropertyDescriptor(global, 'event')
      expect(typeof saved?.get).toBe('function')
      global.event = 'stale'
      expect(global.event).toBe('stale')
      Object.defineProperty(global, 'event', saved as PropertyDescriptor)
      expect(global.event).toBeUndefined()
      // During a dispatch the global reads the event being dispatched, and none after it.
      let seen: unknown
      const button = win.document.querySelector('button') as HTMLButtonElement
      button.addEventListener('click', () => {
        seen = global.event
      })
      const event = new win.MouseEvent('click')
      button.dispatchEvent(event)
      expect(seen).toBe(event)
      expect(global.event).toBeUndefined()
      populated.restore()
      const after = snapshot(global)
      expect(new Set(after.names)).toEqual(new Set(before.names))
      expect(after.symbols).toEqual(before.symbols)
      expect(after.descriptors).toEqual(before.descriptors)
    })
  })

  it('makes a write left in place a plain data property, as the window has it', () => {
    withWindow((win, global) => {
      const populated = populateGlobal(global, win, { replaceableAccessors: true })
      global.event = 'kept'
      expect(Object.getOwnPropertyDescriptor(global, 'event')).toEqual({
        value: 'kept',
        writable: true,
        enumerable: true,
        configurable: true,
      })
      populated.restore()
      expect(Object.hasOwn(global, 'event')).toBe(false)
    })
  })

  it("keeps the override without the option, which is Vitest's rule", () => {
    withWindow((win, global) => {
      const populated = populateGlobal(global, win)
      const saved = Object.getOwnPropertyDescriptor(global, 'event')
      global.event = 'stale'
      Object.defineProperty(global, 'event', saved as PropertyDescriptor)
      expect(global.event).toBe('stale')
      populated.restore()
    })
  })

  it('keeps an override for a setter that leaves the window an accessor', () => {
    let held: unknown = 'first'
    const win = {
      get handler(): unknown {
        return held
      },
      set handler(value: unknown) {
        held = value
      },
    }
    const global = freshGlobal()
    const populated = populateGlobal(global, win, {
      replaceableAccessors: true,
      selfReferences: false,
    })
    global.handler = 'second'
    expect(held).toBe('second')
    expect(typeof Object.getOwnPropertyDescriptor(global, 'handler')?.get).toBe('function')
    expect(global.handler).toBe('second')
    populated.restore()
    expect(Object.hasOwn(global, 'handler')).toBe(false)
  })
})

describe('nodeInternalKeys', () => {
  /** A window's own `File`, of another class than Node's (jsdom's extends jsdom's own `Blob`). */
  class WindowFile {
    readonly name: string
    constructor(_parts: unknown[], name: string) {
      this.name = name
    }
  }
  const NodeFile = globalThis.File
  const NodeFormData = globalThis.FormData
  // Taken now. The vendored key list holds `Blob`, so a window without one would populate it as
  // `undefined`, and Node 22.15's undici reads `Blob` by name too (`makeEntry`'s `instanceof Blob`,
  // node:internal/deps/undici/undici:5157; 24 and 26 read `File` only). The Jest adapter's window
  // holds Node's `Blob` (`env/jsdom-node-blob-form-data`), so the stand-ins here do as well.
  const NodeBlob = globalThis.Blob
  const NODE_INTERNAL_KEYS: readonly string[] = ['File']

  /** What Node's `FormData` (Node's code, reading the global `File` by name) makes of a `Blob`. */
  function formDataEntry(): unknown {
    const formData = new NodeFormData()
    formData.append('a', new NodeBlob(['x']))
    return formData.get('a')
  }

  /** Populates a window holding `WindowFile` as `File`, runs `body`, then restores. */
  function withWindowFile(body: () => void, nodeInternalKeys?: readonly string[]): void {
    const populated = populateGlobal(
      globalThis,
      { File: WindowFile, Blob: NodeBlob },
      {
        selfReferences: false,
        ...(nodeInternalKeys === undefined ? {} : { nodeInternalKeys }),
      },
    )
    try {
      body()
    } finally {
      populated.restore()
    }
    expect(globalThis.File).toBe(NodeFile)
  }

  it("gives Node's own code the global's value and everyone else the window's", () => {
    withWindowFile(() => {
      expect(globalThis.File).toBe(WindowFile)
      expect(formDataEntry()).toBeInstanceOf(NodeFile)
    }, NODE_INTERNAL_KEYS)
  })

  /** Whether this Node's FormData reads the global `File` as it runs (22.15's undici binds it at load). */
  function readsFileByName(): boolean {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'File')
    let reads = 0
    Object.defineProperty(globalThis, 'File', {
      get: () => {
        reads++
        return NodeFile
      },
      configurable: true,
    })
    try {
      formDataEntry()
    } finally {
      if (descriptor !== undefined) Object.defineProperty(globalThis, 'File', descriptor)
    }
    return reads > 0
  }

  it("puts Node's AbortController and AbortSignal back after a window that held its own", () => {
    // The Jest adapter's populate for a window file: the window's pair over Node's, listed for
    // Node's own code too. Isolation `none` swaps environments by restoring it.
    const NodeAbortController = globalThis.AbortController
    const NodeAbortSignal = globalThis.AbortSignal
    class WindowAbortSignal {}
    class WindowAbortController {
      readonly signal = new WindowAbortSignal()
    }
    const keys = ['AbortController', 'AbortSignal']
    const populated = populateGlobal(
      globalThis,
      { AbortController: WindowAbortController, AbortSignal: WindowAbortSignal },
      { selfReferences: false, additionalKeys: keys, nodeInternalKeys: keys },
    )
    try {
      expect(globalThis.AbortController).toBe(WindowAbortController)
      expect(globalThis.AbortSignal).toBe(WindowAbortSignal)
    } finally {
      populated.restore()
    }
    expect(globalThis.AbortController).toBe(NodeAbortController)
    expect(globalThis.AbortSignal).toBe(NodeAbortSignal)
    expect(new AbortController().signal).toBeInstanceOf(NodeAbortSignal)
  })

  it("gives Node's code the window's value without the option", () => {
    const byName = readsFileByName()
    withWindowFile(() => {
      expect(formDataEntry()).toBeInstanceOf(byName ? WindowFile : NodeFile)
    })
  })

  it("gives Node a listed Blob it reads by name (22.15 does) the global's, not the window's", () => {
    class WindowBlob {}
    const populated = populateGlobal(
      globalThis,
      { File: WindowFile, Blob: WindowBlob },
      { selfReferences: false, nodeInternalKeys: ['Blob', 'File'] },
    )
    try {
      expect(globalThis.Blob).toBe(WindowBlob)
      expect(formDataEntry()).toBeInstanceOf(NodeFile)
    } finally {
      populated.restore()
    }
    expect(globalThis.Blob).toBe(NodeBlob)
  })

  it('reads the frames with its own formatter, whatever Error.prepareStackTrace returns', () => {
    const previous = Error.prepareStackTrace
    for (const format of [(_error: Error, frames: NodeJS.CallSite[]) => frames, () => 42]) {
      Error.prepareStackTrace = format
      try {
        withWindowFile(() => {
          expect(globalThis.File).toBe(WindowFile)
          expect(formDataEntry()).toBeInstanceOf(NodeFile)
          expect(Error.prepareStackTrace).toBe(format)
        }, NODE_INTERNAL_KEYS)
      } finally {
        Error.prepareStackTrace = previous
      }
    }
  })

  it('puts Error.stackTraceLimit back, also when it is 0', () => {
    const previous = Error.stackTraceLimit
    Error.stackTraceLimit = 0
    try {
      withWindowFile(() => {
        expect(formDataEntry()).toBeInstanceOf(NodeFile)
        expect(Error.stackTraceLimit).toBe(0)
      }, NODE_INTERNAL_KEYS)
    } finally {
      Error.stackTraceLimit = previous
    }
  })

  it('takes the value of a global that is a lazy accessor once, as it populates', () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'File')
    let reads = 0
    Object.defineProperty(globalThis, 'File', {
      get: () => {
        reads++
        return NodeFile
      },
      configurable: true,
    })
    try {
      withWindowFile(() => {
        expect(reads).toBe(1)
        expect(formDataEntry()).toBeInstanceOf(NodeFile)
        expect(formDataEntry()).toBeInstanceOf(NodeFile)
        expect(reads).toBe(1)
      }, NODE_INTERNAL_KEYS)
    } finally {
      if (descriptor !== undefined) Object.defineProperty(globalThis, 'File', descriptor)
    }
  })

  it("captures no stack when the window's value is the global's", () => {
    const capture = Error.captureStackTrace
    let captures = 0
    const populated = populateGlobal(
      globalThis,
      { File: NodeFile, Blob: NodeBlob },
      { selfReferences: false, nodeInternalKeys: NODE_INTERNAL_KEYS },
    )
    Error.captureStackTrace = (target: object, below?: Function) => {
      captures++
      capture(target, below)
    }
    try {
      expect(globalThis.File).toBe(NodeFile)
      expect(formDataEntry()).toBeInstanceOf(NodeFile)
    } finally {
      Error.captureStackTrace = capture
      populated.restore()
    }
    expect(captures).toBe(0)
  })
})

describe('callerFileName', () => {
  /** Called from this file: the frame above `getter` is this test file's. */
  const read = (): string | undefined => callerFileName(read)

  it('names the file of the frame that called the getter', () => {
    expect(read()).toMatch(/populate\.test\.ts$/)
  })

  it('is undefined when the caller has no file name', () => {
    expect(callerFileName(() => undefined)).toBeUndefined()
    expect(Reflect.apply(callerFileName, undefined, [() => 0])).toBeUndefined()
  })

  it('reads with its own formatter and puts the formatter and the limit back', () => {
    const previous = Error.prepareStackTrace
    const limit = Error.stackTraceLimit
    try {
      for (const format of [() => 42, (_error: Error, frames: NodeJS.CallSite[]) => frames]) {
        Error.prepareStackTrace = format
        Error.stackTraceLimit = 0
        expect(read()).toMatch(/populate\.test\.ts$/)
        expect(Error.prepareStackTrace).toBe(format)
        expect(Error.stackTraceLimit).toBe(0)
      }
    } finally {
      Error.prepareStackTrace = previous
      Error.stackTraceLimit = limit
    }
  })

  it('removes a stackTraceLimit that was not an own property, and restores it when the capture throws', () => {
    const own = Object.getOwnPropertyDescriptor(Error, 'stackTraceLimit')
    const format = Error.prepareStackTrace
    try {
      Reflect.deleteProperty(Error, 'stackTraceLimit')
      expect(read()).toMatch(/populate\.test\.ts$/)
      expect(Object.hasOwn(Error, 'stackTraceLimit')).toBe(false)
      Object.defineProperty(Error, 'stackTraceLimit', {
        value: 7,
        writable: true,
        configurable: true,
      })
      const capture = Error.captureStackTrace
      Error.captureStackTrace = () => {
        throw new RangeError('boom')
      }
      try {
        expect(() => callerFileName(read)).toThrow('boom')
      } finally {
        Error.captureStackTrace = capture
      }
      expect(Error.stackTraceLimit).toBe(7)
      expect(Error.prepareStackTrace).toBe(format)
    } finally {
      if (own !== undefined) Object.defineProperty(Error, 'stackTraceLimit', own)
    }
  })
})
