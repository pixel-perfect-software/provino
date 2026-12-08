// The adapter puts the worker's global back however a file ended: a class whose `teardown` throws, a
// setup that fails, and built-ins (`fetch`, `setTimeout`) a test replaced. Jest gives each file a
// fresh vm context, so none of these can reach the next file there; here the worker's global is
// shared, so the adapter does the restoring. In process, with a stand-in environment class.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createContext, runInContext } from 'node:vm'
import { test } from 'provino'
import { setupContext } from './internal/setup-context.ts'
import { fromJestEnvironment, type JestEnvironmentClass } from './jest-environment.ts'

const global = globalThis as Record<string, unknown>

/** A stand-in window: its `window` is itself, as on jsdom's and happy-dom's (the adapter's window test). */
function asWindow<T extends object>(global: T): T {
  return Object.assign(global, { window: global })
}

function environmentClass(
  behaviour: { setup?: () => Promise<void>; teardown?: () => Promise<void> } = {},
): { Class: JestEnvironmentClass; torn: () => number } {
  let torn = 0
  class Fake {
    readonly global = asWindow({ document: { title: 'fake' }, __fromFakeEnvironment: 1 })
    async setup(): Promise<void> {
      await behaviour.setup?.()
    }
    async teardown(): Promise<void> {
      torn++
      await behaviour.teardown?.()
    }
  }
  return { Class: Fake as unknown as JestEnvironmentClass, torn: () => torn }
}

const cleanOf = (): boolean =>
  !('document' in global) && !('__fromFakeEnvironment' in global) && !('__added' in global)

test('a class that makes its window in `setup()` is a window: populated, and its timers die with it', async () => {
  class LateWindow {
    readonly global: Record<string, unknown> = { __fromFakeEnvironment: 1 }
    async setup(): Promise<void> {
      this.global.document = { title: 'late' }
      this.global.window = this.global
    }
    async teardown(): Promise<void> {}
  }
  const instance = await fromJestEnvironment(LateWindow as unknown as JestEnvironmentClass).setup(
    setupContext('restore.test.js'),
    undefined,
  )
  assert.ok('window' in global, 'its self-references are on the global')
  const fired: string[] = []
  // Jest's window has no setImmediate, so a file's timer is a timeout.
  assert.equal(typeof setImmediate, 'undefined', 'no setImmediate in a window file')
  setTimeout(() => fired.push('the file’s'), 5)
  await instance.teardown()
  assert.equal(typeof setImmediate, 'function', 'back after the teardown')
  // The file's timeout would have fired by now.
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.deepEqual(fired, [], 'cancelled when the window closed')
  assert.ok(cleanOf())
})

test('a teardown that throws still puts the global back, and the error is rethrown', async () => {
  const { Class } = environmentClass({
    teardown: async () => {
      throw new Error('teardown boom')
    },
  })
  const instance = await fromJestEnvironment(Class).setup(
    setupContext('restore.test.js'),
    undefined,
  )
  assert.ok('document' in global)
  global.__added = 1
  await assert.rejects(async () => instance.teardown(), /teardown boom/)
  assert.ok(cleanOf(), 'no accessor of the window stays on the worker global')
})

test('a setup that rejects tears the environment down and leaves nothing behind', async () => {
  const { Class, torn } = environmentClass({
    setup: async () => {
      throw new Error('setup boom')
    },
  })
  await assert.rejects(
    async () => fromJestEnvironment(Class).setup(setupContext('restore.test.js'), undefined),
    /setup boom/,
  )
  assert.equal(torn(), 1, 'teardown ran, as Jest runs it')
  assert.ok(cleanOf())
})

test('a built-in a test replaced on the global is back after teardown', async () => {
  const { Class } = environmentClass()
  const keys = ['fetch', 'setTimeout', 'structuredClone'] as const
  const originals = keys.map((key) => Object.getOwnPropertyDescriptor(globalThis, key))
  const instance = await fromJestEnvironment(Class).setup(
    setupContext('restore.test.js'),
    undefined,
  )
  for (const key of keys) global[key] = () => 'mocked'
  try {
    await instance.teardown()
    keys.forEach((key, index) => {
      const now = Object.getOwnPropertyDescriptor(globalThis, key)
      assert.equal(now?.value, originals[index]?.value, `${key} is the original`)
    })
  } finally {
    keys.forEach((key, index) => {
      const original = originals[index]
      if (original !== undefined) Object.defineProperty(globalThis, key, original)
    })
  }
})

const FETCH_KEYS = ['fetch', 'Request', 'Response', 'Headers'] as const

test("a window file sees none of Node's fetch globals, as Jest's window has none, and the next file sees them again", async () => {
  const before = FETCH_KEYS.map((key) => Object.getOwnPropertyDescriptor(globalThis, key))
  assert.ok(
    before.every((descriptor) => descriptor !== undefined),
    'the worker has them',
  )
  const { Class } = environmentClass()
  const instance = await fromJestEnvironment(Class).setup(
    setupContext('restore.test.js'),
    undefined,
  )
  try {
    for (const key of FETCH_KEYS) assert.equal(key in globalThis, false, `${key} is gone`)
  } finally {
    await instance.teardown()
  }
  FETCH_KEYS.forEach((key, index) => {
    assert.deepEqual(
      Object.getOwnPropertyDescriptor(globalThis, key),
      before[index],
      `${key} is back`,
    )
  })
})

test("a window with a fetch of its own keeps it (jest-fixed-jsdom's), and a Node class keeps Node's", async () => {
  const own = async (): Promise<string> => 'the window’s'
  class FetchWindow {
    readonly global = asWindow({ document: { title: 'fetch' }, fetch: own })
    async setup(): Promise<void> {}
    async teardown(): Promise<void> {}
  }
  const window = await fromJestEnvironment(FetchWindow as unknown as JestEnvironmentClass).setup(
    setupContext('restore.test.js'),
    undefined,
  )
  try {
    assert.equal(typeof global.fetch, 'function', 'the window has one, so the file has one')
    assert.equal('Request' in globalThis, false, 'what the window lacks is still gone')
  } finally {
    await window.teardown()
  }
  class NodeLike {
    readonly global = { __fromFakeEnvironment: 1 }
    async setup(): Promise<void> {}
    async teardown(): Promise<void> {}
  }
  const node = await fromJestEnvironment(NodeLike as unknown as JestEnvironmentClass).setup(
    setupContext('restore.test.js'),
    undefined,
  )
  try {
    for (const key of FETCH_KEYS) assert.ok(key in globalThis, `${key} stays: no window`)
  } finally {
    await node.teardown()
  }
})

test('an assignment to a closure-backed accessor (`performance`) does not reach the next file', async () => {
  const { Class } = environmentClass()
  const original = global.performance
  const fake = { now: () => 0 }
  const instance = await fromJestEnvironment(Class).setup(
    setupContext('restore.test.js'),
    undefined,
  )
  global.performance = fake
  try {
    assert.equal(global.performance, fake, 'the file sees its own value')
    await instance.teardown()
    assert.equal(global.performance, original, 'the next file sees the original')
  } finally {
    global.performance = original
  }
})

test("with processObject per-file, the file sees the class's own `process`, and the next file the worker's", async () => {
  const worker = process
  const fileProcess = { env: { FROM_THE_CLASS: '1' } }
  class WithProcess {
    readonly global = { process: fileProcess }
    async setup(): Promise<void> {}
    async teardown(): Promise<void> {}
  }
  const Class = WithProcess as unknown as JestEnvironmentClass
  const perFile = { ...setupContext('restore.test.js'), processObject: 'per-file' } as const
  const instance = await fromJestEnvironment(Class).setup(perFile, undefined)
  try {
    assert.equal(
      globalThis.process as unknown,
      fileProcess,
      "the class's copy, as Jest installs it",
    )
  } finally {
    await instance.teardown()
  }
  assert.equal(globalThis.process, worker, 'the worker’s own is back')
  const shared = await fromJestEnvironment(Class).setup(
    { ...setupContext('restore.test.js'), processObject: 'shared' },
    undefined,
  )
  try {
    assert.equal(globalThis.process, worker, 'shared: the worker’s own')
  } finally {
    await shared.teardown()
  }
})

test("with windowIntrinsics worker, a window's roots end in the worker's Object and Error", async () => {
  // A window whose built-ins are a vm context's, with classes made outside it and rooted in them,
  // as jsdom links `EventTarget` and `DOMException`, which it keeps in a constructor registry.
  const realm = runInContext('globalThis', createContext({})) as Record<string, unknown>
  const windowObject = realm.Object as ObjectConstructor
  const windowError = realm.Error as ErrorConstructor
  for (const [windowIntrinsics, expected] of [
    ['worker', true],
    ['window', false],
  ] as const) {
    class EventTarget {}
    class DOMException {}
    Object.setPrototypeOf(EventTarget.prototype, windowObject.prototype)
    Object.setPrototypeOf(DOMException.prototype, windowError.prototype)
    class Windowed {
      readonly global = asWindow({
        document: {},
        Object: windowObject,
        Error: windowError,
        EventTarget,
        DOMException,
        [Symbol.for('[webidl2js] constructor registry')]: { EventTarget, DOMException },
      })
      async setup(): Promise<void> {}
      async teardown(): Promise<void> {}
    }
    const instance = await fromJestEnvironment(Windowed as unknown as JestEnvironmentClass).setup(
      { ...setupContext('restore.test.js'), windowIntrinsics },
      undefined,
    )
    try {
      assert.equal(new EventTarget() instanceof Object, expected)
      assert.equal(new DOMException() instanceof Error, expected)
    } finally {
      await instance.teardown()
    }
  }
  assert.ok(cleanOf())
})

test("with windowIntrinsics worker, the global reads as the window's, and the restore puts Node's back", async () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, Symbol.toStringTag)
  for (const [windowIntrinsics, expected] of [
    ['worker', true],
    ['window', false],
  ] as const) {
    class Window {
      get [Symbol.toStringTag](): string {
        return 'Window'
      }
    }
    class Windowed {
      readonly global = asWindow(
        Object.assign(new Window(), {
          document: {},
          [Symbol.for('[webidl2js] constructor registry')]: {},
        }),
      )
      async setup(): Promise<void> {}
      async teardown(): Promise<void> {}
    }
    const instance = await fromJestEnvironment(Windowed as unknown as JestEnvironmentClass).setup(
      { ...setupContext('restore.test.js'), windowIntrinsics },
      undefined,
    )
    try {
      assert.equal(globalThis.constructor === Window, expected, `${windowIntrinsics}: constructor`)
      assert.equal(
        Object.prototype.toString.call(globalThis),
        expected ? '[object Window]' : '[object global]',
        `${windowIntrinsics}: tag`,
      )
    } finally {
      await instance.teardown()
    }
    assert.equal(Object.hasOwn(globalThis, 'constructor'), false, 'no own constructor is left')
    assert.deepEqual(Object.getOwnPropertyDescriptor(globalThis, Symbol.toStringTag), before)
    assert.equal(Object.prototype.toString.call(globalThis), '[object global]')
  }
  assert.ok(cleanOf())
})

test('a populated key the test made non-configurable is reported, and the rest is restored (D22)', () => {
  // A non-configurable key can never be removed from the real global, so this runs in a child.
  const adapter = new URL('./jest-environment.ts', import.meta.url).href
  const script = `
    import { fromJestEnvironment } from ${JSON.stringify(adapter)}
    class Fake {
      global = Object.assign({ document: { title: 'fake' }, __fromFakeEnvironment: 1 }, { get window() { return this } })
      async setup() {}
      async teardown() {}
    }
    const instance = await fromJestEnvironment(Fake).setup(
      { options: {}, realm: 'worker', scope: 'file', testPath: process.cwd() + '/a.test.js', pragmas: {}, console, signal: new AbortController().signal },
      undefined,
    )
    Object.defineProperty(globalThis, 'document', { value: 1, configurable: false })
    const report = await instance.teardown()
    const left = ['window', 'self', 'top', 'parent', '__fromFakeEnvironment'].filter((key) => Reflect.has(globalThis, key))
    console.log('RESULT ' + JSON.stringify({ report, left }))
  `
  const output = execFileSync(
    process.execPath,
    ['--conditions=provino-source', '--input-type=module', '--eval', script],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  )
  const line = output.split('\n').find((text) => text.startsWith('RESULT '))
  assert.ok(line !== undefined, output)
  const result = JSON.parse(line.slice('RESULT '.length)) as {
    report: { leakedGlobals: string[] } | undefined
    left: string[]
  }
  assert.deepEqual(result.report?.leakedGlobals, ['document'])
  assert.deepEqual(result.left, [], 'window, self, top and parent are gone')
})
