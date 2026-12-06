// Under a Jest window, Node's setImmediate, clearImmediate and MessageChannel are hidden from the
// test (Jest's window has none) and kept for the DOM package's own code, which in Jest reads Node's
// real global. Who reads is the one frame above the global's getter, and the DOM package is the one
// the environment loaded, found by its root wherever it is installed. In process, with a stand-in
// DOM package written to the OS temp dir in two layouts.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, fn, test } from 'provino'
import { setupContext } from './internal/setup-context.ts'
import { fromJestEnvironment, type JestEnvironmentClass } from './jest-environment.ts'
import { installWindowTimers } from './window-timers.ts'

/** What the stand-in DOM package exports. */
interface DomPackage {
  readonly JSDOM: new () => object
  readonly read: () => readonly string[]
  readonly immediate: () => unknown
  readonly invoke: <T>(callback: () => T) => T
  readonly schedule: (callback: () => void) => void
}

// A CommonJS module, as jsdom is: its own code reads the globals by name.
const API = [
  "'use strict'",
  'class JSDOM {}',
  'exports.JSDOM = JSDOM',
  'exports.read = () => [typeof setImmediate, typeof clearImmediate, typeof MessageChannel]',
  'exports.immediate = () => setImmediate',
  'exports.invoke = (callback) => callback()',
  'exports.schedule = (callback) => setImmediate(callback)',
  '',
].join('\n')

let root: string | undefined
const temp = (): string => {
  root ??= mkdtempSync(join(tmpdir(), 'provino-scheduling-'))
  return root
}
afterAll(() => {
  if (root !== undefined) rmSync(root, { recursive: true, force: true })
})

/** The package at `dir` under the temp root, loaded by Node's own require. */
function domPackage(dir: string): DomPackage {
  const base = join(temp(), dir)
  mkdirSync(join(base, 'lib'), { recursive: true })
  writeFileSync(join(base, 'package.json'), JSON.stringify({ name: 'jsdom', main: 'lib/api.js' }))
  writeFileSync(join(base, 'lib/api.js'), API)
  return createRequire(import.meta.url)(join(base, 'lib/api.js')) as DomPackage
}

/** A window environment whose `dom` is the package's, as jest-environment-jsdom's is. */
function windowClass(dom: DomPackage): JestEnvironmentClass {
  class Window {
    readonly dom = new dom.JSDOM()
    // Its `window` is itself, as on jsdom's (the adapter's window test).
    readonly global: Record<string, unknown> = { document: { title: 'window' } }
    constructor() {
      this.global.window = this.global
    }
    async setup(): Promise<void> {}
    async teardown(): Promise<void> {}
  }
  return Window as unknown as JestEnvironmentClass
}

const KEYS = ['setImmediate', 'clearImmediate', 'MessageChannel'] as const
const typesOf = (): readonly string[] => [
  typeof setImmediate,
  typeof clearImmediate,
  typeof MessageChannel,
]

async function inWindow(dom: DomPackage, body: () => Promise<void> | void): Promise<void> {
  // The worker's timer wrappers stay once installed: the baseline is taken with them on.
  installWindowTimers()
  const before = KEYS.map((key) => Object.getOwnPropertyDescriptor(globalThis, key))
  const instance = await fromJestEnvironment(windowClass(dom)).setup(
    setupContext('scheduling.test.js'),
    undefined,
  )
  try {
    await body()
  } finally {
    await instance.teardown()
  }
  expect(KEYS.map((key) => Object.getOwnPropertyDescriptor(globalThis, key))).toEqual(before)
}

const NONE = ['undefined', 'undefined', 'undefined']
const REAL = ['function', 'function', 'function']

describe.each([
  ['installed as node_modules/jsdom', 'node_modules/jsdom'],
  ['vendored outside node_modules, under another name', 'vendor/dom-copy'],
])('a DOM package %s', (_layout, dir) => {
  const dom = lazyDom(dir)

  test("its own code finds Node's scheduling globals and the test's finds none", async () => {
    await inWindow(dom(), () => {
      expect(typesOf()).toEqual(NONE)
      expect(dom().read()).toEqual(REAL)
    })
  })

  test('a callback of the test that the package calls finds none', async () => {
    await inWindow(dom(), async () => {
      expect(dom().invoke(typesOf)).toEqual(NONE)
      const seen = await new Promise<readonly string[]>((resolve) =>
        dom().schedule(() => resolve(typesOf())),
      )
      expect(seen).toEqual(NONE)
    })
  })

  test("an assignment is the test's: the package keeps Node's own, and teardown takes it back", async () => {
    await inWindow(dom(), () => {
      const real = dom().immediate()
      expect(typeof real).toBe('function')
      const polyfill = fn()
      ;(globalThis as Record<string, unknown>).setImmediate = polyfill
      expect(setImmediate).toBe(polyfill)
      expect(dom().immediate()).toBe(real)
      ;(globalThis as Record<string, unknown>).setImmediate = undefined
      expect(typeof setImmediate).toBe('undefined')
      expect(dom().immediate()).toBe(real)
      expect(polyfill).not.toHaveBeenCalled()
    })
  })
})

/** Writes and loads the package once, on first use (a test file does no work when imported). */
function lazyDom(dir: string): () => DomPackage {
  let loaded: DomPackage | undefined
  return () => {
    loaded ??= domPackage(dir)
    return loaded
  }
}
