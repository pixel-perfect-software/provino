// The dialect's checks against the file's realm (`vendor/file-realm.ts`): off the realm tier the
// worker's built-ins alone, at it the file context's too.
import { createContext, runInContext } from 'node:vm'
import { afterEach, describe, expect, it } from 'provino'
import {
  fileGlobal,
  fileRealm,
  format,
  getType,
  isInstanceOf,
  isIntrinsic,
  patchRealmAware,
  useFileRealm,
} from './vendor/file-realm.ts'
import { any, anything } from './vendor/jest-expect/asymmetricMatchers.ts'

/** A file's context, as the realm tier gives one, with a window that is its own global. */
function contextGlobal(): typeof globalThis {
  const context = createContext()
  return runInContext('globalThis.window = globalThis; globalThis', context) as typeof globalThis
}

const realm = contextGlobal()
const there = <T>(code: string): T => realm.eval(code) as T

afterEach(() => {
  useFileRealm({})
})

describe('off the realm tier', () => {
  it("answers with the worker's built-ins alone", () => {
    useFileRealm({ fileRealm: () => null })
    expect(fileRealm()).toBe(null)
    expect(fileGlobal()).toBe(globalThis)
    expect(isIntrinsic(Number, 'Number')).toBe(true)
    expect(isIntrinsic(realm.Number, 'Number')).toBe(false)
    expect(isInstanceOf(there('new Error()'), 'Error')).toBe(false)
    expect(getType(there('/x/'))).toBe('object')
    expect(getType(/x/)).toBe('regexp')
    expect(any(realm.Number).asymmetricMatch(7)).toBe(false)
    expect(any(Number).asymmetricMatch(7)).toBe(true)
  })

  it('a host with no realm reads as none', () => {
    useFileRealm({})
    expect(fileRealm()).toBe(null)
    expect(isIntrinsic(realm.Array, 'Array')).toBe(false)
  })
})

describe('at the realm tier', () => {
  it("answers with the file context's built-ins too", () => {
    useFileRealm({ fileRealm: () => realm })
    expect(fileGlobal()).toBe(realm)
    expect(isIntrinsic(realm.Number, 'Number')).toBe(true)
    expect(isIntrinsic(Number, 'Number')).toBe(true)
    expect(isInstanceOf(there('new Error()'), 'Error')).toBe(true)
    expect(isInstanceOf(there("new String('x')"), 'String')).toBe(true)
    expect(isInstanceOf(there('({})'), 'Error')).toBe(false)
  })

  it("names the context's regular expression, map, set and date as @jest/get-type names this realm's", () => {
    useFileRealm({ fileRealm: () => realm })
    expect(getType(there('/x/'))).toBe('regexp')
    expect(getType(there('new Map()'))).toBe('map')
    expect(getType(there('new Set()'))).toBe('set')
    expect(getType(there('new Date(0)'))).toBe('date')
    expect(getType(there('({})'))).toBe('object')
  })

  it("matches the context's own constructors in expect.any, as Jest's expect in the context does", () => {
    useFileRealm({ fileRealm: () => realm })
    expect(any(realm.Number).asymmetricMatch(7)).toBe(true)
    expect(any(realm.String).asymmetricMatch(there("new String('x')"))).toBe(true)
    expect(any(realm.Function).asymmetricMatch(() => {})).toBe(true)
    expect(any(realm.Object).asymmetricMatch({})).toBe(true)
    expect(any(realm.Array).asymmetricMatch([])).toBe(true)
    expect(any(realm.Number).asymmetricMatch('7')).toBe(false)
    expect(any(realm.Number).getExpectedType()).toBe('number')
    expect(anything().asymmetricMatch(0)).toBe(true)
  })

  it("prints the file's window as [Window]-style, by its constructor's name, nested too", () => {
    useFileRealm({ fileRealm: () => realm })
    expect(format(realm)).toBe('[Object]')
    expect(format({ view: realm })).toBe('Object {\n  "view": [Object],\n}')
    useFileRealm({ fileRealm: () => null })
    expect(format({ n: 1 })).toBe('Object {\n  "n": 1,\n}')
  })
})

describe('patchRealmAware', () => {
  it("wraps a package's getType and format once, each calling the package's own", () => {
    const calls: string[] = []
    const getTypeExports = {
      getType: (value: unknown) => {
        calls.push('getType')
        return typeof value === 'object' ? 'object' : 'other'
      },
    }
    const formatExports = {
      format: (_value: unknown) => {
        calls.push('format')
        return 'formatted'
      },
    }
    const load = (name: string): unknown =>
      name === '@jest/get-type' ? getTypeExports : formatExports
    const ownGetType = getTypeExports.getType
    patchRealmAware(load)
    const wrapped = getTypeExports.getType
    patchRealmAware(load)
    expect(getTypeExports.getType).toBe(wrapped)
    expect(wrapped).not.toBe(ownGetType)
    useFileRealm({ fileRealm: () => realm })
    expect(getTypeExports.getType(there('/x/'))).toBe('regexp')
    useFileRealm({ fileRealm: () => null })
    expect(getTypeExports.getType(there('/x/'))).toBe('object')
    expect(formatExports.format({})).toBe('formatted')
    expect(calls).toEqual(['getType', 'getType', 'format'])
  })

  it('leaves a package it cannot load alone', () => {
    expect(() =>
      patchRealmAware(() => {
        throw new Error('not installed')
      }),
    ).not.toThrow()
  })
})
