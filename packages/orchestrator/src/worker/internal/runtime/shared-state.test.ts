import type { ModuleId, SharedModule, SharedModules } from '@provino/types'
import { describe, expect, it } from 'provino'
import { createSharedStateCheck } from './shared-state.ts'

const NONE: ReadonlySet<string> = new Set()

/** A loader's shared modules the test sets by hand; `reads` counts each `get`. */
function fakeModules(): SharedModules & {
  set(id: string, exports: unknown, esm?: boolean): void
  remove(id: string): void
  evaluate(id: string, exports: unknown, esm?: boolean): void
  readonly reads: string[]
} {
  const modules = new Map<string, SharedModule>()
  const listeners = new Set<(module: SharedModule) => void>()
  const reads: string[] = []
  const moduleOf = (id: string, exports: unknown, esm = true): SharedModule => ({
    id: id as ModuleId,
    exports,
    esm,
    reexports: NONE,
  })
  return {
    reads,
    get(id) {
      reads.push(id)
      return modules.get(id)
    },
    onEvaluated(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    watchExternalLoads: () => () => {},
    set: (id, exports, esm) => modules.set(id, moduleOf(id, exports, esm)),
    remove: (id) => modules.delete(id),
    evaluate(id, exports, esm) {
      const module = moduleOf(id, exports, esm)
      modules.set(id, module)
      for (const listener of listeners) listener(module)
    },
  }
}

const ids = (...paths: string[]): ModuleId[] => paths.map((path) => path as ModuleId)
const textOf = (event: { text: string } | undefined): string | undefined =>
  event?.text.split("'none': ")[1]?.split('. A test')[0]

describe('the shared-state check (B29b)', () => {
  const check = (modules?: SharedModules) =>
    createSharedStateCheck({
      modules,
      rootDir: '/root',
      perFile: ['/root/setup.js'],
      ignoreGlobals: ['__ignored'],
    })

  it('reports a key of the global, a patched prototype and process.env, and only what is still as the file left it', () => {
    const global: Record<string, unknown> = { process: { env: { KEEP: 'x' } }, Array }
    const shared = check()
    expect(shared.begin('/root/a.test.js', global)).toBe(undefined)
    global.added = 1
    global.putBack = 1
    global.__ignored = 1
    ;(global.process as { env: Record<string, string> }).env.NEW = '1'
    const patch = () => 'patched'
    Object.defineProperty(Array.prototype, '__b29bPatch', { value: patch, configurable: true })
    try {
      shared.end([])
      // A setup file (or anything between the files) put this one back before the next began.
      delete global.putBack
      const warning = shared.begin('/root/b.test.js', global)
      expect(textOf(warning)).toBe('globalThis.added, Array.prototype.__b29bPatch, process.env.NEW')
      expect(warning?.text).toMatch(
        /^Provino: \/root\/a\.test\.js changed shared state that \/root\/b\.test\.js starts with/,
      )
      expect(warning?.text).toContain("or use isolation 'registry'")
    } finally {
      Reflect.deleteProperty(Array.prototype, '__b29bPatch')
    }
  })

  it('advises no other isolation for a built-in alone, which every tier shares', () => {
    const global: Record<string, unknown> = { Array }
    const shared = check()
    shared.begin('/root/a.test.js', global)
    Object.defineProperty(Array.prototype, '__b29bOnly', { value: 1, configurable: true })
    try {
      shared.end([])
      const warning = shared.begin('/root/b.test.js', global)
      expect(textOf(warning)).toBe('Array.prototype.__b29bOnly')
      expect(warning?.text).not.toContain('registry')
    } finally {
      Reflect.deleteProperty(Array.prototype, '__b29bOnly')
    }
  })

  it('reads a key left holding undefined as the absent key it began as, both ways', () => {
    const global: Record<string, unknown> = { wasUndefined: undefined }
    const shared = check()
    shared.begin('/root/a.test.js', global)
    global.flag = undefined
    delete global.wasUndefined
    shared.end([])
    expect(shared.begin('/root/b.test.js', global)).toBe(undefined)
  })

  it('does not count a lazy global settling on its first read', () => {
    const global: Record<string, unknown> = {}
    const value = { lazy: true }
    Object.defineProperty(global, 'lazyThing', {
      configurable: true,
      enumerable: true,
      get() {
        Object.defineProperty(global, 'lazyThing', { value, configurable: true, writable: true })
        return value
      },
    })
    const shared = check()
    shared.begin('/root/a.test.js', global)
    expect(global.lazyThing).toBe(value)
    shared.end([])
    expect(shared.begin('/root/b.test.js', global)).toBe(undefined)
  })

  it('leaves out what an external load changed on the global and the built-ins, for the worker', () => {
    const global: Record<string, unknown> = { Reflect }
    const shared = check()
    shared.begin('/root/a.test.js', global)
    const end = shared.watchExternalLoad()
    global.polyfilled = 1
    Object.defineProperty(Reflect, '__b29bMetadata', { value: 1, configurable: true })
    try {
      expect(end?.()).toBe(false)
      global.byTheFile = 1
      shared.end([])
      expect(textOf(shared.begin('/root/b.test.js', global))).toBe('globalThis.byTheFile')
      // Between files no file is running: nothing is watched.
      shared.end([])
      expect(shared.watchExternalLoad()).toBe(null)
    } finally {
      Reflect.deleteProperty(Reflect, '__b29bMetadata')
    }
  })

  it('reports a module whose exports were replaced by the module itself, not each key inside', () => {
    const modules = fakeModules()
    const shared = check(modules)
    modules.evaluate('/root/lib/cjs.js', { a: 1, b: 2 }, false)
    shared.begin('/root/a.test.js', {})
    modules.set('/root/lib/cjs.js', { a: 3 }, false)
    shared.end(ids('/root/lib/cjs.js'))
    expect(textOf(shared.begin('/root/b.test.js', {}))).toBe('lib/cjs.js')
  })

  it('takes a module the file evaluates as it finished evaluating, and leaves out a module that is gone and the per-file ones', () => {
    const modules = fakeModules()
    const shared = check(modules)
    shared.begin('/root/a.test.js', {})
    const store = { count: 0, cache: new Map<string, number>() }
    modules.evaluate('/root/store.js', { store })
    const gone = { list: [] as number[] }
    modules.evaluate('/root/gone.js', { gone })
    const setup = { seen: 0 }
    modules.evaluate('/root/setup.js', { setup })
    modules.evaluate('/root/a.test.js', { mine: { seen: 0 } })
    store.count = 1
    store.cache.set('k', 1)
    gone.list.push(1)
    setup.seen = 1
    shared.end(ids('/root/a.test.js', '/root/store.js', '/root/gone.js', '/root/setup.js'))
    modules.remove('/root/gone.js')
    expect(textOf(shared.begin('/root/b.test.js', {}))).toBe('store.js: store.count')
  })

  it('names a collection by its size, and looks inside an export only while it is the same object', () => {
    const modules = fakeModules()
    const shared = check(modules)
    const cache = new Set<number>()
    modules.evaluate('/root/cache.js', { cache, holder: { inner: 1 } })
    shared.begin('/root/a.test.js', {})
    cache.add(1)
    modules.set('/root/cache.js', { cache, holder: { inner: 2 } })
    shared.end(ids('/root/cache.js'))
    expect(textOf(shared.begin('/root/b.test.js', {}))).toBe(
      'cache.js: cache (size), cache.js: holder',
    )
  })

  it('reads only the modules the file reached, never an earlier test file', () => {
    const modules = fakeModules()
    const shared = check(modules)
    modules.evaluate('/root/reached.js', { value: 1 })
    modules.evaluate('/root/other.js', { value: 1 })
    shared.begin('/root/a.test.js', {})
    modules.evaluate('/root/a.test.js', { value: 1 })
    shared.end(ids('/root/a.test.js', '/root/reached.js'))
    shared.begin('/root/b.test.js', {})
    shared.end(ids('/root/a.test.js', '/root/b.test.js', '/root/reached.js'))
    expect(modules.reads).toEqual(['/root/reached.js', '/root/reached.js'])
  })

  it('never throws on exports it cannot read, and looks into no proxy', () => {
    const modules = fakeModules()
    const { proxy, revoke } = Proxy.revocable({}, {})
    revoke()
    let traps = 0
    const counted = new Proxy(
      {},
      {
        ownKeys(target) {
          traps++
          return Reflect.ownKeys(target)
        },
      },
    )
    const shared = check(modules)
    shared.begin('/root/a.test.js', {})
    modules.evaluate('/root/revoked.js', proxy, false)
    modules.evaluate('/root/counted.js', { counted })
    modules.evaluate('/root/counted-cjs.js', counted, false)
    shared.end(ids('/root/revoked.js', '/root/counted.js', '/root/counted-cjs.js'))
    expect(shared.begin('/root/b.test.js', {})).toBe(undefined)
    expect(traps).toBe(0)
  })

  it('reads an export * re-export by its getter, never calling it', () => {
    const modules = fakeModules()
    let calls = 0
    const exports = {}
    Object.defineProperty(exports, 'fromCjs', {
      enumerable: true,
      get: () => {
        calls++
        return 1
      },
    })
    const module: SharedModule = {
      id: '/root/barrel.js' as ModuleId,
      exports,
      esm: true,
      reexports: new Set(['fromCjs']),
    }
    const shared = check({
      get: () => module,
      onEvaluated: () => () => {},
      watchExternalLoads: () => () => {},
    })
    shared.begin('/root/a.test.js', {})
    shared.end(ids('/root/barrel.js'))
    shared.begin('/root/b.test.js', {})
    shared.end(ids('/root/barrel.js'))
    expect(calls).toBe(0)
    expect(modules.reads).toEqual([])
  })

  it('stops on an error of its own with one debug note, and never throws', () => {
    const global: Record<string, unknown> = {}
    const shared = check({
      get: () => {
        throw new Error('unreadable')
      },
      onEvaluated: () => () => {},
      watchExternalLoads: () => () => {},
    })
    shared.begin('/root/a.test.js', global)
    expect(() => shared.end(ids('/root/x.js'))).not.toThrow()
    const note = shared.begin('/root/b.test.js', global)
    expect(note?.level).toBe('debug')
    expect(note?.text).toContain('unreadable')
    global.later = 1
    shared.end([])
    expect(shared.begin('/root/c.test.js', global)).toBe(undefined)
  })

  it('names a value once per worker, and says nothing after the last file', () => {
    const global: Record<string, unknown> = {}
    const shared = check()
    for (const file of ['a', 'b', 'c']) {
      shared.begin(`/root/${file}.test.js`, global)
      global.counter = file
      shared.end([])
    }
    // b changed the same key again, but it was named already.
    expect(shared.begin('/root/d.test.js', global)).toBe(undefined)
    shared.stop()
  })
})
