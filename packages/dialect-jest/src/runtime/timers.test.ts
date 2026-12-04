// The timer members of `jest`: what they are, what they return, and that they act on the clock of
// the file running when they are called. Their behaviour against the real Jest is the harness's
// timer corpus (`mocking/timers-*`).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMockRegistry } from '@provino/mock'
import { resolvePolicy } from '@provino/policy'
import { createFakeClock, type FakeClock } from '@provino/timers'
import type { MockPolicy } from '@provino/types'
import { jestPolicy } from '../dialect.ts'
import { type JestGlobalsHost, type JestObject, jestGlobals, jestModuleScope } from './globals.ts'
import {
  runRegistered,
  setUpJestExpect,
  standInGlobal,
  timerHost,
} from './internal/test-support.ts'
import { jestLegacyTimers } from './legacy-timers.ts'

const policy = resolvePolicy(jestPolicy)

/** A `jest` over a clock on a stand-in global; `swap` replaces the clock `host.timers()` returns. */
async function jestOver(t: Parameters<typeof setUpJestExpect>[0]): Promise<{
  readonly jest: JestObject
  readonly module: JestObject
  readonly env: typeof globalThis
  readonly warnings: string[]
  readonly swap: (clock: FakeClock) => void
}> {
  const { expect } = setUpJestExpect(t)
  const warnings: string[] = []
  const env = standInGlobal(warnings)
  const mocks = createMockRegistry()
  let host: JestGlobalsHost | undefined
  // The worker's wiring: the policy's legacy timers over the host, made when a clock first needs
  // them. The host is read only then, so it may be built after the clock.
  const lazyHost = new Proxy({}, { get: (_, key) => Reflect.get(host as object, key) })
  let clock = createFakeClock(env, policy.timers, {
    legacy: jestLegacyTimers(env, lazyHost) as () => FakeClock,
  })
  let jest: JestObject | undefined
  await runRegistered((api) => {
    host = {
      api,
      expect,
      registry: () => {
        throw new Error('this test does not use the module registry')
      },
      mocks: () => mocks,
      moduleMocks: () => {
        throw new Error('this test does not use the module-mock registry')
      },
      mockPolicy: policy.mock as MockPolicy,
      ...timerHost(env),
      timers: () => clock,
    }
    jest = jestGlobals(host).jest
  }, policy.core)
  assert.ok(host && jest)
  const module = jestModuleScope(host)('/a.ts').jest as JestObject
  const swap = (next: FakeClock): void => {
    clock = next
  }
  return { jest, module, env, warnings, swap }
}

test('the global jest and a module`s own jest have the timer members of Jest 30.5', async (t) => {
  const { jest, module } = await jestOver(t)
  const names = [
    'useFakeTimers',
    'useRealTimers',
    'runAllTimers',
    'runAllTimersAsync',
    'runOnlyPendingTimers',
    'runOnlyPendingTimersAsync',
    'advanceTimersByTime',
    'advanceTimersByTimeAsync',
    'advanceTimersToNextTimer',
    'advanceTimersToNextTimerAsync',
    'advanceTimersToNextFrame',
    'runAllTicks',
    'clearAllTimers',
    'getTimerCount',
    'now',
    'setSystemTime',
    'getRealSystemTime',
    'setTimerTickMode',
    'runAllImmediates',
  ]
  for (const object of [jest, module]) {
    for (const name of names) assert.equal(typeof Reflect.get(object, name), 'function', name)
    // Vitest's members are not Jest's.
    assert.equal('isFakeTimers' in object, false)
    assert.equal('getMockedSystemTime' in object, false)
  }
})

test('useFakeTimers, useRealTimers and setTimerTickMode return the object; the rest return nothing', async (t) => {
  const { jest, module } = await jestOver(t)
  for (const object of [jest, module]) {
    assert.equal(object.useFakeTimers(), object)
    assert.equal(object.setTimerTickMode({ mode: 'manual' }), object)
    assert.equal(object.advanceTimersByTime(1), undefined)
    assert.equal(object.runAllTimers(), undefined)
    assert.equal(object.clearAllTimers(), undefined)
    assert.equal(object.setSystemTime(0), undefined)
    assert.equal(await object.advanceTimersByTimeAsync(1), undefined)
    assert.equal(object.useRealTimers(), object)
  }
})

test('the timer members act on the clock of the file running when they are called', async (t) => {
  const { jest, env, swap } = await jestOver(t)
  const policyTimers = policy.timers
  const second = createFakeClock(env, policyTimers)
  jest.useFakeTimers({ now: 100 })
  assert.equal(jest.now(), 100)
  jest.useRealTimers()
  swap(second)
  jest.useFakeTimers({ now: 5000 })
  assert.equal(jest.now(), 5000, 'now reads the clock the host hands out now')
  jest.useRealTimers()
})

test('runAllImmediates is for legacy timers: under the modern ones it throws Jest’s TypeError', async (t) => {
  const { jest } = await jestOver(t)
  assert.throws(
    () => jest.runAllImmediates(),
    new TypeError('`jest.runAllImmediates()` is only available when using legacy fake timers.'),
  )
})

test('advancing while timers are real warns with Jest`s text and carries on', async (t) => {
  const { jest, warnings } = await jestOver(t)
  jest.advanceTimersByTime(10)
  assert.equal(warnings.length, 1)
  assert.match(
    warnings[0] ?? '',
    /^A function to advance timers was called but the timers APIs are not replaced with fake timers\. Call `jest\.useFakeTimers\(\)` in this test file or enable fake timers for all tests by setting 'fakeTimers': \{'enableGlobally': true\} in Jest configuration file\.\nStack Trace:\n/,
  )
})

test('useFakeTimers({ legacyFakeTimers: true }) installs Jest’s legacy timers: mock functions', async (t) => {
  const { jest, env } = await jestOver(t)
  const real = { setTimeout: env.setTimeout, setImmediate: env.setImmediate }
  assert.equal(jest.useFakeTimers({ legacyFakeTimers: true }), jest)
  try {
    assert.equal(jest.isMockFunction(env.setTimeout), true)
    assert.equal(jest.isMockFunction(env.setImmediate), true)
    const log: string[] = []
    env.setTimeout(() => log.push('timeout'), 10)
    env.setImmediate(() => log.push('immediate'))
    assert.equal(jest.getTimerCount(), 2)
    jest.runAllImmediates()
    jest.advanceTimersByTime(10)
    assert.deepEqual(log, ['immediate', 'timeout'])
    assert.equal(jest.now(), 10, 'the legacy clock starts at 0')
    assert.throws(
      () => jest.setSystemTime(0),
      new TypeError('`jest.setSystemTime()` is not available when using legacy fake timers.'),
    )
    await assert.rejects(
      jest.runAllTimersAsync(),
      new TypeError('`jest.runAllTimersAsync()` is not available when using legacy fake timers.'),
    )
  } finally {
    jest.useRealTimers()
  }
  assert.equal(env.setTimeout, real.setTimeout)
  assert.equal(env.setImmediate, real.setImmediate)
})

test('setTimerTickMode under legacy timers throws Jest’s TypeError before it reads the mode', async (t) => {
  const { jest } = await jestOver(t)
  jest.useFakeTimers({ legacyFakeTimers: true })
  try {
    const refused = new TypeError(
      '`jest.setTimerTickMode()` is not available when using legacy fake timers.',
    )
    // jest-runtime 30.5.2 checks the implementation first (`JestGlobals.ts` `setTimerTickMode`).
    assert.throws(() => jest.setTimerTickMode({ mode: 'manual' }), refused)
    assert.throws(
      () => (jest.setTimerTickMode as (mode: unknown) => unknown)({ mode: 'no such mode' }),
      refused,
    )
    assert.throws(() => (jest.setTimerTickMode as (mode: unknown) => unknown)('bogus'), refused)
  } finally {
    jest.useRealTimers()
  }
})

test('legacy timers made over the modern fakes put the real timers back', async (t) => {
  const { jest, env } = await jestOver(t)
  const real = { setTimeout: env.setTimeout, setImmediate: env.setImmediate }
  // The clock reads the real timers when the worker makes it, before anything is faked
  // (`mocking/timers-legacy-switch`).
  jest.useFakeTimers()
  jest.useFakeTimers({ legacyFakeTimers: true })
  jest.useRealTimers()
  assert.equal(env.setTimeout, real.setTimeout)
  assert.equal(env.setImmediate, real.setImmediate)
  jest.useFakeTimers()
  jest.useRealTimers()
})
