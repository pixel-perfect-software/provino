import { runInNewContext } from 'node:vm'
import type { JsonValue } from '@provino/types'
import { describe, expect, it } from 'provino'
import { assignEnvironmentOptions, rootInFileRealm, rootInWorkerRealm } from './realm-values.ts'
import { any, objectContaining } from './vendor/jest-expect/asymmetricMatchers.ts'

/** A fresh vm context's global. */
const newRealm = (): typeof globalThis => runInNewContext('globalThis') as typeof globalThis

/** Stand-ins for the injected globals: functions with members, and a `jest` object. */
function fakeGlobals() {
  const each = (): void => {}
  const only = (): void => {}
  const test = Object.assign((): void => {}, { each, only })
  const any = (): void => {}
  const expect = Object.assign((): void => {}, { not: { any } })
  const fn = (): void => {}
  const jest = { fn }
  return { globals: { test, expect, jest }, each, only, any, fn }
}

describe('rootInFileRealm', () => {
  it("gives the injected functions, and those hanging off them, each realm file's Function in turn", () => {
    const { globals, each, only, any: notAny } = fakeGlobals()
    const root = rootInFileRealm(() => globals)
    try {
      const first = newRealm()
      root(first)
      for (const fn of [globals.test, globals.expect, each, only, notAny]) {
        expect(fn instanceof first.Function).toBe(true)
      }
      const second = newRealm()
      root(second)
      expect(globals.test instanceof second.Function).toBe(true)
      expect(globals.test instanceof first.Function).toBe(false)
      expect(globals.test()).toBe(undefined)
    } finally {
      root(globalThis)
    }
  })

  it("leaves jest alone: Jest's own jest.fn() is no Function of the file's realm", () => {
    const { globals, fn } = fakeGlobals()
    const root = rootInFileRealm(() => globals)
    try {
      const realm = newRealm()
      root(realm)
      expect(fn instanceof realm.Function).toBe(false)
      expect(Object.getPrototypeOf(globals.jest)).toBe(Object.prototype)
    } finally {
      root(globalThis)
    }
  })

  it("makes the asymmetric matchers the realm's Objects, and they still match", () => {
    const root = rootInFileRealm(() => ({}))
    try {
      const realm = newRealm()
      root(realm)
      expect(any(Number) instanceof realm.Object).toBe(true)
      expect(objectContaining({}) instanceof realm.Object).toBe(true)
      expect(any(Number).asymmetricMatch(1)).toBe(true)
      expect({ a: 1 }).toEqual(objectContaining({ a: 1 }))
    } finally {
      root(globalThis)
    }
    expect(Object.getPrototypeOf(any(Number)) instanceof Object).toBe(true)
  })
})

/** An `expect` stand-in whose `extend` adds asymmetric forms to it and to its `not`, as `@provino/expect`'s does. */
function extendingExpect() {
  const not: Record<string, unknown> = { any: (): void => {} }
  const define = (owner: object, name: string, value: unknown): void => {
    Object.defineProperty(owner, name, {
      configurable: true,
      enumerable: true,
      value,
      writable: true,
    })
  }
  const expect = Object.assign((): void => {}, {
    not,
    extend: function extend(matchers: Record<string, unknown>): void {
      for (const name of Object.keys(matchers)) {
        if (typeof matchers[name] !== 'function') {
          const error = new TypeError(`${name} is no matcher`)
          Error.captureStackTrace(error, extend)
          throw error
        }
        define(expect, name, (): object => ({ name }))
        define(not, name, (): object => ({ name, not: true }))
      }
    },
  })
  return expect
}

describe('rootInFileRealm and expect', () => {
  it("roots expect.not, and what expect.extend adds while the file runs, in that file's realm", () => {
    const stand = extendingExpect()
    const root = rootInFileRealm(() => ({ expect: stand }))
    try {
      const first = newRealm()
      root(first)
      expect(stand.not instanceof first.Object).toBe(true)
      stand.extend({ toBeEven: () => ({ pass: true }) })
      const forms = stand as unknown as Record<string, unknown>
      expect(forms.toBeEven instanceof first.Function).toBe(true)
      expect(stand.not.toBeEven instanceof first.Function).toBe(true)
      expect(stand.extend instanceof first.Function).toBe(true)
      // The next realm file: what the last one rooted is found again and takes its realm.
      const second = newRealm()
      root(second)
      expect(stand.not instanceof second.Object).toBe(true)
      expect(forms.toBeEven instanceof second.Function).toBe(true)
      stand.extend({ toBeOdd: () => ({ pass: true }) })
      expect(forms.toBeOdd instanceof second.Function).toBe(true)
      expect(stand.not.toBeOdd instanceof second.Function).toBe(true)
    } finally {
      rootInWorkerRealm()
    }
    expect(stand.not instanceof Object).toBe(true)
  })

  it("keeps expect.extend's own failure, its stack starting at the caller", () => {
    const stand = extendingExpect()
    const root = rootInFileRealm(() => ({ expect: stand }))
    try {
      root(newRealm())
      let thrown: unknown
      try {
        stand.extend({ bad: 1 })
      } catch (error) {
        thrown = error
      }
      expect(thrown).toBeInstanceOf(TypeError)
      const frames = String((thrown as Error).stack)
        .split('\n')
        .slice(1)
      expect(frames[0]).toContain('realm-values.test.ts')
      expect(frames.join('\n')).not.toContain('realm-values.ts')
    } finally {
      rootInWorkerRealm()
    }
  })

  it("rootInWorkerRealm puts every value back on the worker's prototypes", () => {
    const { globals, each } = fakeGlobals()
    const root = rootInFileRealm(() => globals)
    const realm = newRealm()
    root(realm)
    rootInWorkerRealm()
    expect(globals.test instanceof Function).toBe(true)
    expect(each instanceof Function).toBe(true)
    expect(globals.expect.not instanceof Object).toBe(true)
    expect(any(Number) instanceof Object).toBe(true)
    expect(any(Number) instanceof realm.Object).toBe(false)
  })
})

describe('assignEnvironmentOptions', () => {
  const nodeEnvironment = (testEnvironmentOptions: JsonValue) => ({
    name: 'node',
    options: { projectConfig: { testEnvironmentOptions } },
  })

  it("puts each option on the file's global as jest-environment-node's Object.assign does", () => {
    const realm = newRealm()
    const process = { title: 'file' }
    Object.defineProperty(realm, 'process', {
      configurable: true,
      enumerable: false,
      value: process,
      writable: true,
    })
    const nested = { list: [1, 2] }
    assignEnvironmentOptions(realm, nodeEnvironment({ answer: 42, nested, process: 'option' }))
    const descriptor = (key: string) => Object.getOwnPropertyDescriptor(realm, key)
    expect(descriptor('answer')).toEqual({
      configurable: true,
      enumerable: true,
      value: 42,
      writable: true,
    })
    expect(Reflect.get(realm, 'nested')).toBe(nested)
    // `process` is installed after the options: the option leaves only the property's kind.
    expect(descriptor('process')).toEqual({
      configurable: true,
      enumerable: true,
      value: process,
      writable: true,
    })
  })

  it('leaves an environment the adapter runs alone: its class assigns them itself', () => {
    const realm = newRealm()
    assignEnvironmentOptions(realm, {
      name: 'jest-environment',
      options: { projectConfig: { testEnvironmentOptions: { answer: 42 } } },
    })
    expect(Reflect.has(realm, 'answer')).toBe(false)
    assignEnvironmentOptions(realm, { name: 'node', options: {} })
    expect(Reflect.has(realm, 'answer')).toBe(false)
  })
})
