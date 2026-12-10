// A jsdom file's `window`, `self`, `top` and `parent` are accessors on the global, as they are on
// the window Jest hands the test (recorded: `env/window-self-references`). Run against the
// project's own `jest-environment-jsdom` (29.7, jsdom 20, whose four are all configurable getters
// with no setter) through the adapter. This matches jest-environment-jsdom 29, not Jest 30.5's
// jsdom 26, whose `window` and `top` are not configurable (divergence DV239 under an explicit
// `registry` run, the adapter's worker path tested here: ours stay configurable, so the global is
// restored; at the default `realm` tier the test reads the window itself). The descriptor shape
// itself is `populate.test.ts`'s.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { spyOn, test } from 'provino'
import { setupContext } from './internal/setup-context.ts'
import { fromJestEnvironment, type JestEnvironmentClass } from './jest-environment.ts'

const require = createRequire(import.meta.url)
const KEYS = ['window', 'self', 'top', 'parent'] as const
type Key = (typeof KEYS)[number]

function jsdom29(): JestEnvironmentClass {
  const loaded = require('jest-environment-jsdom-29') as {
    default?: JestEnvironmentClass
    TestEnvironment?: JestEnvironmentClass
  }
  const Class = loaded.TestEnvironment ?? loaded.default
  assert.ok(Class, 'jest-environment-jsdom 29.7 exports its class')
  return Class
}

const projectConfig = { testEnvironmentOptions: {}, globals: {}, cwd: process.cwd() }

/** The four keys' descriptors on the worker's global, now. */
function descriptors(): Map<Key, PropertyDescriptor | undefined> {
  return new Map(KEYS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
}

/** One environment, built once per test the same way. */
async function setUp(): Promise<{ teardown(): unknown }> {
  const context = {
    ...setupContext('window-references.test.js'),
    windowIntrinsics: 'worker' as const,
  }
  return fromJestEnvironment(jsdom29(), projectConfig, {}).setup(context, undefined)
}

test('the four names are accessors, spied on and restored one by one, and gone after teardown', async () => {
  const before = descriptors()
  const instance = await setUp()
  const global = globalThis as unknown as Record<Key, unknown>
  try {
    for (const key of KEYS) {
      assert.equal(typeof Object.getOwnPropertyDescriptor(globalThis, key)?.get, 'function', key)
      const spy = spyOn(global, key, 'get').mockReturnValue(undefined)
      assert.equal(global[key], undefined, key)
      spy.mockRestore()
      assert.equal(global[key], globalThis, key)
    }
  } finally {
    await instance.teardown()
  }
  assert.deepEqual(descriptors(), before)
})
