// T8.3 (happy-dom): a fresh GlobalWindow per file on the worker's own global, fully restored.
// These tests change the real `globalThis`, so each puts the keys it touched back whether or not
// `teardown` worked (`guarded`).
import type { EnvironmentSetupContext } from '@provino/types'
import { describe, expect, it } from 'provino'
import { type HappyDomEnvironmentOptions, happyDomEnvironment } from './index.ts'
import { loadHappyDom } from './internal/load.ts'

type Key = string | symbol

function context(
  options: HappyDomEnvironmentOptions = {},
  realm: 'worker' | 'context' = 'worker',
): EnvironmentSetupContext<HappyDomEnvironmentOptions> {
  return {
    options,
    realm,
    scope: 'file',
    testPath: '/a.test.ts',
    pragmas: {},
    console,
    signal: new AbortController().signal,
  }
}

function properties(): ReadonlyMap<Key, PropertyDescriptor> {
  const all = new Map<Key, PropertyDescriptor>()
  for (const key of Reflect.ownKeys(globalThis)) {
    const descriptor = Reflect.getOwnPropertyDescriptor(globalThis, key)
    if (descriptor !== undefined) all.set(key, descriptor)
  }
  return all
}

/** Runs `body`, then puts every key the global has now or had before back as it was. */
async function guarded(body: () => Promise<void>): Promise<void> {
  const before = properties()
  try {
    await body()
  } finally {
    for (const key of Reflect.ownKeys(globalThis)) {
      if (!before.has(key)) Reflect.deleteProperty(globalThis, key)
    }
    for (const [key, descriptor] of before) {
      const now = Reflect.getOwnPropertyDescriptor(globalThis, key)
      if (now === undefined || now.get !== descriptor.get || now.value !== descriptor.value) {
        Reflect.defineProperty(globalThis, key, descriptor)
      }
    }
  }
}

/** The window's members the tests read, off the global (this project has no DOM lib). */
interface Dom {
  readonly window: unknown
  readonly location: { readonly href: string }
  readonly innerWidth: number
  readonly innerHeight: number
  readonly matchMedia: unknown
  readonly ResizeObserver: unknown
  readonly document: {
    body: { innerHTML: string; append(node: unknown): void }
    createElement(tag: string): {
      scrollIntoView: unknown
      animate: unknown
      getClientRects(): { length: number }
    }
    getElementById(id: string): unknown
  }
  requestAnimationFrame(callback: () => void): number
  readonly DOMException: new (message: string) => object
}
const dom = (): Dom => globalThis as unknown as Dom

async function setUp(options: HappyDomEnvironmentOptions = {}) {
  const prepared = await happyDomEnvironment.prepare?.({})
  return await happyDomEnvironment.setup(context(options), prepared)
}

describe('the happy-dom environment', () => {
  it('puts a window on the global with the default url, and takes it off exactly', async () => {
    await guarded(async () => {
      const before = properties()
      const instance = await setUp()
      const g = globalThis as unknown as Record<string, unknown>
      expect(g.window).toBe(globalThis)
      expect(g.document).toBeDefined()
      expect((g.location as { href: string }).href).toBe('http://localhost:3000/')
      const report = await instance.teardown()
      expect(report).toBeUndefined()
      const after = properties()
      expect([...after.keys()].map(String).sort()).toEqual([...before.keys()].map(String).sort())
      for (const [key, descriptor] of before) {
        expect(after.get(key)?.value).toBe(descriptor.value)
        expect(after.get(key)?.get).toBe(descriptor.get)
      }
    })
  })

  it('takes url, width and height from the options', async () => {
    await guarded(async () => {
      const instance = await setUp({ url: 'http://example.test/x', width: 640, height: 480 })
      expect(dom().location.href).toBe('http://example.test/x')
      expect(dom().innerWidth).toBe(640)
      expect(dom().innerHeight).toBe(480)
      await instance.teardown()
    })
  })

  it('has the browser APIs jsdom lacks, so it installs no stand-ins', async () => {
    await guarded(async () => {
      const instance = await setUp()
      const el = dom().document.createElement('div')
      dom().document.body.append(el)
      expect(typeof dom().matchMedia).toBe('function')
      expect(typeof dom().ResizeObserver).toBe('function')
      expect(typeof el.scrollIntoView).toBe('function')
      expect(typeof el.animate).toBe('function')
      expect(el.getClientRects().length).toBe(1)
      await instance.teardown()
    })
  })

  it("gives nodes the worker's Object and Error", async () => {
    await guarded(async () => {
      const instance = await setUp()
      expect(dom().document.createElement('div') instanceof Object).toBe(true)
      expect(new (dom().DOMException)('x') instanceof Error).toBe(true)
      await instance.teardown()
    })
  })

  it("cancels the window's own timers at teardown", async () => {
    await guarded(async () => {
      const instance = await setUp()
      let fired = false
      // The window's own timers (an animation frame here): Node's `setTimeout` stays on the global
      // and is the worker's to clear (`orchestrator.windowFileWork`).
      dom().requestAnimationFrame(() => {
        fired = true
      })
      await instance.teardown()
      await new Promise((resolve) => setImmediate(resolve))
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(fired).toBe(false)
    })
  })

  it('puts back what the test added or changed', async () => {
    await guarded(async () => {
      const instance = await setUp()
      ;(globalThis as Record<string, unknown>).addedByTest = 1
      await instance.teardown()
      expect('addedByTest' in globalThis).toBe(false)
    })
  })

  it('gives each setup a new window', async () => {
    await guarded(async () => {
      const first = await setUp()
      dom().document.body.innerHTML = '<p id="mark">a</p>'
      await first.teardown()
      const second = await setUp()
      expect(dom().document.getElementById('mark')).toBeNull()
      await second.teardown()
    })
  })

  it('refuses the context realm with its code', async () => {
    const prepared = await happyDomEnvironment.prepare?.({})
    expect(() => happyDomEnvironment.setup(context({}, 'context'), prepared)).toThrow(
      expect.objectContaining({ code: 'ENV_HAPPY_DOM_REALM_UNSUPPORTED' }),
    )
  })

  it('maps a missing happy-dom to its code and rethrows any other load error', async () => {
    const missing = Object.assign(
      new Error("Cannot find package 'happy-dom' imported from /x.js"),
      {
        code: 'ERR_MODULE_NOT_FOUND',
      },
    )
    await expect(loadHappyDom(() => Promise.reject(missing))).rejects.toMatchObject({
      code: 'ENV_HAPPY_DOM_NOT_INSTALLED',
      cause: missing,
    })
    const nested = Object.assign(new Error("Cannot find package 'other' imported from /x.js"), {
      code: 'ERR_MODULE_NOT_FOUND',
    })
    await expect(loadHappyDom(() => Promise.reject(nested))).rejects.toBe(nested)
    const broken = new SyntaxError('bad')
    await expect(loadHappyDom(() => Promise.reject(broken))).rejects.toBe(broken)
  })

  it('refuses a setup with nothing prepared', () => {
    expect(() => happyDomEnvironment.setup(context(), undefined)).toThrow(
      expect.objectContaining({ code: 'ENV_HAPPY_DOM_NOT_PREPARED' }),
    )
  })
})
