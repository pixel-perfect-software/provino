import type { SharedModule, SharedModules } from '@provino/loader'
import type { ModuleId } from '@provino/types'
import { describe, expect, it } from 'provino'
import { createSharedStateCheck } from './shared-state.ts'

/** A loader's shared modules the test sets by hand. */
function fakeModules(): SharedModules & {
  set(module: SharedModule): void
  remove(id: string): void
  evaluate(module: SharedModule): void
} {
  const modules = new Map<string, SharedModule>()
  const listeners = new Set<(module: SharedModule) => void>()
  return {
    current: () => [...modules.values()],
    onEvaluated(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set: (module) => modules.set(module.id, module),
    remove: (id) => modules.delete(id),
    evaluate(module) {
      modules.set(module.id, module)
      for (const listener of listeners) listener(module)
    },
  }
}

const id = (path: string): ModuleId => path as ModuleId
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
      shared.end()
      // A setup file (or anything between the files) put this one back before the next began.
      delete global.putBack
      const warning = shared.begin('/root/b.test.js', global)
      expect(textOf(warning)).toBe('globalThis.added, Array.prototype.__b29bPatch, process.env.NEW')
      expect(warning?.text).toMatch(
        /^Provino: \/root\/a\.test\.js changed shared state that \/root\/b\.test\.js starts with/,
      )
    } finally {
      Reflect.deleteProperty(Array.prototype, '__b29bPatch')
    }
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
    shared.end()
    expect(shared.begin('/root/b.test.js', global)).toBe(undefined)
  })

  it('reports a module whose exports were replaced by the module itself, not each key inside', () => {
    const modules = fakeModules()
    modules.set({ id: id('/root/lib/cjs.js'), exports: { a: 1, b: 2 }, esm: false })
    const shared = check(modules)
    shared.begin('/root/a.test.js', {})
    modules.set({ id: id('/root/lib/cjs.js'), exports: { a: 3 }, esm: false })
    shared.end()
    expect(textOf(shared.begin('/root/b.test.js', {}))).toBe('lib/cjs.js')
  })

  it('takes a module the file evaluates as it finished evaluating, and leaves out a module that is gone and the per-file ones', () => {
    const modules = fakeModules()
    const shared = check(modules)
    shared.begin('/root/a.test.js', {})
    const store = { count: 0 }
    modules.evaluate({ id: id('/root/store.js'), exports: { store }, esm: true })
    const gone = { list: [] as number[] }
    modules.evaluate({ id: id('/root/gone.js'), exports: { gone }, esm: true })
    const setup = { seen: 0 }
    modules.evaluate({ id: id('/root/setup.js'), exports: { setup }, esm: true })
    store.count = 1
    gone.list.push(1)
    setup.seen = 1
    shared.end()
    modules.remove('/root/gone.js')
    expect(textOf(shared.begin('/root/b.test.js', {}))).toBe('store.js: store.count')
  })

  it('names a value once per worker, and says nothing after the last file', () => {
    const global: Record<string, unknown> = {}
    const shared = check()
    for (const file of ['a', 'b', 'c']) {
      shared.begin(`/root/${file}.test.js`, global)
      global.counter = file
      shared.end()
    }
    // b changed the same key again, but it was named already.
    expect(shared.begin('/root/d.test.js', global)).toBe(undefined)
    shared.stop()
  })
})
