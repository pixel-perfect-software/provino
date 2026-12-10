import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'provino'
import { rootInFileRealm } from './realm-values.ts'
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
