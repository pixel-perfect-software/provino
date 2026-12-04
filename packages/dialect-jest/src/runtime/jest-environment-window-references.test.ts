// A jsdom file's `window`, `self`, `top` and `parent` are accessors on the global, as they are on
// the window Jest hands the test (recorded: `env/window-self-references`; jsdom 20's are all
// configurable, so a test can spy on the getter to simulate a server render). Run against the
// project's own `jest-environment-jsdom` (29.7, jsdom 20) through the adapter.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import type { EnvironmentSetupContext } from '@provino/types'
import { spyOn, test } from 'provino'
import { fromJestEnvironment, type JestEnvironmentClass } from './jest-environment.ts'

const require = createRequire(import.meta.url)
const KEYS = ['window', 'self', 'top', 'parent'] as const

function setupContext(): EnvironmentSetupContext<{ readonly [key: string]: never }> {
  return {
    options: {},
    realm: 'worker',
    scope: 'file',
    testPath: `${process.cwd()}/window-references.test.js`,
    pragmas: {},
    console,
    signal: new AbortController().signal,
    windowIntrinsics: 'worker',
  } as unknown as EnvironmentSetupContext<{ readonly [key: string]: never }>
}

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
const globalConfig = {}

test('window, self, top and parent are configurable accessors that return the global', async () => {
  const instance = await fromJestEnvironment(jsdom29(), projectConfig, globalConfig).setup(
    setupContext(),
    undefined,
  )
  const seen = KEYS.map((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key)
    return {
      key,
      accessor: typeof descriptor?.get === 'function' && !('value' in (descriptor ?? {})),
      configurable: descriptor?.configurable,
      enumerable: descriptor?.enumerable,
      returnsGlobal: descriptor?.get?.call(globalThis) === globalThis,
    }
  })
  try {
    assert.deepEqual(
      seen,
      KEYS.map((key) => ({
        key,
        accessor: true,
        configurable: true,
        enumerable: true,
        returnsGlobal: true,
      })),
    )
  } finally {
    await instance.teardown()
  }
  for (const key of KEYS)
    assert.ok(!(key in globalThis) || key === 'self' || key === 'top' || key === 'parent')
})

test('a getter spy on window replaces it and restores it', async () => {
  const instance = await fromJestEnvironment(jsdom29(), projectConfig, globalConfig).setup(
    setupContext(),
    undefined,
  )
  try {
    const spy = spyOn(globalThis as { window?: unknown }, 'window', 'get').mockReturnValue(
      undefined,
    )
    assert.equal(typeof (globalThis as { window?: unknown }).window, 'undefined')
    spy.mockRestore()
    assert.equal((globalThis as { window?: unknown }).window, globalThis)
  } finally {
    await instance.teardown()
  }
})
