// A file in a realm of its own (`CreateExpectOptions.realm`, `StateSourceOptions.realm`): a failure's
// error and its `matcherResult`, and the matcher state, are that realm's objects; off it, nothing
// changes. The realm is a real vm context, as the worker's `realm` tier gives a file.
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { describe, expect, test } from 'provino'
import { MatcherResultError } from './expect.ts'
import { testEngine, testTable, testTask } from './internal/test-support.ts'
import type { ExpectRealm } from './state.ts'
import {
  equals,
  getObjectSubset,
  iterableEquality,
  subsetEquality,
} from './vendor/expect-utils/index.ts'
import { useRealmReader } from './vendor/expect-utils/jasmineUtils.ts'

/** A fresh vm context's global. */
const newRealm = (): ExpectRealm => runInNewContext('globalThis') as ExpectRealm

/** What `fn` threw. */
function thrownBy(fn: () => unknown): unknown {
  try {
    fn()
  } catch (error) {
    return error
  }
  assert.fail('expected a throw')
}

describe("a file's own realm", () => {
  test("a failure is the realm's Error, of a class named as the table says, with its matcherResult the realm's Object", () => {
    const realm = newRealm()
    const { expect } = testEngine({
      realm: () => realm,
      table: { ...testTable(), errorClassName: 'NamedAssertionError' },
    })
    const error = thrownBy(() => expect(1).toBe(2)) as MatcherResultError
    assert.ok(error instanceof realm.Error)
    // Not `assert.ok(!…)`: its assertion signature would narrow `error` to `never` below.
    assert.equal(error instanceof Error, false)
    assert.notEqual(error.constructor, realm.Error)
    assert.equal(Object.getPrototypeOf(error.constructor), realm.Error)
    assert.equal(error.constructor.name, 'NamedAssertionError')
    assert.equal(error.name, 'Error')
    assert.deepEqual(Object.keys(error), ['matcherResult'])
    assert.ok(error.matcherResult instanceof realm.Object)
    assert.equal(error.matcherResult?.message, 'toBe: 1 vs 2')
  })

  test('one class per realm: a second failure in a realm shares it, another realm has its own', () => {
    const first = newRealm()
    const second = newRealm()
    let realm = first
    const { expect } = testEngine({ realm: () => realm })
    const a = thrownBy(() => expect(1).toBe(2)) as Error
    const b = thrownBy(() => expect(1).toBe(3)) as Error
    realm = second
    const c = thrownBy(() => expect(1).toBe(4)) as Error
    assert.equal(a.constructor, b.constructor)
    assert.notEqual(a.constructor, c.constructor)
    assert.ok(c instanceof second.Error)
    assert.equal(a.constructor.name, 'MatcherResultError')
  })

  test("a settled failure under .resolves is the realm's too", async () => {
    const realm = newRealm()
    const { expect } = testEngine({ realm: () => realm })
    const error = await (expect(Promise.resolve(1)).resolves.toBe(2) as Promise<void>).then(
      () => assert.fail('expected a rejection'),
      (reason: unknown) => reason,
    )
    assert.ok(error instanceof realm.Error)
  })

  test("no realm yet (null) is the worker's class", () => {
    const { expect } = testEngine({ realm: () => null })
    const error = thrownBy(() => expect(1).toBe(2))
    assert.ok(error instanceof MatcherResultError)
    assert.ok((error as MatcherResultError).matcherResult instanceof Object)
  })

  test("getState() is the realm's Object, in a test and outside one", () => {
    const realm = newRealm()
    const { expect, source, current } = testEngine({ realm: () => realm })
    source.startFile('/a.test.ts')
    assert.ok(expect.getState() instanceof realm.Object)
    current.enter(testTask('a', ['a']))
    assert.ok(expect.getState() instanceof realm.Object)
    assert.equal(expect.getState().currentTestName, 'a')
  })
})

describe("equality in a file's own realm", () => {
  /** An Error of `realm` with extra own enumerable properties. */
  const inRealm = (realm: ExpectRealm, message: string, extra = false): Error => {
    const made = new realm.Error(message)
    return extra ? Object.assign(made, { code: 'E_TEST', detail: 'd' }) : made
  }

  /** Runs `fn` with the realm installed as the reader, then clears it. */
  const withRealm = (realm: ExpectRealm, fn: () => void): void => {
    useRealmReader(() => realm)
    try {
      fn()
    } finally {
      useRealmReader(undefined)
    }
  }

  test("two Errors of the file's realm are equal by message, whatever their own properties", () => {
    const realm = newRealm()
    withRealm(realm, () => {
      expect(equals(inRealm(realm, 'boom', true), inRealm(realm, 'boom'))).toBe(true)
      expect(equals(inRealm(realm, 'boom', true), inRealm(realm, 'bang'))).toBe(false)
    })
  })

  test("a worker's Error with own properties is not equal to the file's Error of the same message (as under .not in Jest)", () => {
    const realm = newRealm()
    const workerError = Object.assign(new Error('boom'), { code: 'E_TEST', detail: 'd' })
    withRealm(realm, () => {
      expect(equals(workerError, inRealm(realm, 'boom'))).toBe(false)
      expect(equals(inRealm(realm, 'boom'), workerError)).toBe(false)
      // The reader reaches the matcher: `.not` passes, as in Jest.
      const { expect: engineExpect } = testEngine({ realm: () => realm })
      engineExpect(workerError).not.toEqual(inRealm(realm, 'boom'))
    })
  })

  test("two Sets and two Maps of the file's realm are not compared as objects with keys", () => {
    const realm = newRealm()
    const FileSet = (realm as unknown as { Set: SetConstructor }).Set
    const FileMap = (realm as unknown as { Map: MapConstructor }).Map
    withRealm(realm, () => {
      expect(subsetEquality(new FileSet([1]), new FileSet([2]))).toBe(undefined)
      expect(subsetEquality(new FileMap([[1, 1]]), new FileMap([[2, 2]]))).toBe(undefined)
      expect(equals(new FileSet([1, 2]), new FileSet([1, 2]), [iterableEquality])).toBe(true)
      expect(equals(new FileSet([1, 2]), new FileSet([1, 3]), [iterableEquality])).toBe(false)
      expect(equals(new FileMap([[1, 'a']]), new FileMap([[1, 'a']]), [iterableEquality])).toBe(
        true,
      )
      expect(equals(new FileMap([[1, 'a']]), new FileMap([[1, 'b']]), [iterableEquality])).toBe(
        false,
      )
    })
  })

  test("a Date of the file's realm is returned whole by getObjectSubset (toMatchObject)", () => {
    const realm = newRealm()
    const date = new (realm as unknown as { Date: DateConstructor }).Date(0)
    withRealm(realm, () => {
      expect(getObjectSubset(date, {})).toBe(date)
    })
  })

  test("with a file realm, a worker's built-ins are not the intrinsics (Jest's context sees them as plain objects)", () => {
    const realm = newRealm()
    withRealm(realm, () => {
      expect(subsetEquality(new Set([1]), new Set([2]))).toBe(true)
    })
  })

  test('without a reader the worker is used: its Errors compare by message, a file-realm Error by own properties', () => {
    const realm = newRealm()
    expect(equals(Object.assign(new Error('boom'), { code: 'E_TEST' }), new Error('boom'))).toBe(
      true,
    )
    expect(subsetEquality(new Set([1]), new Set([2]))).toBe(undefined)
    expect(equals(inRealm(realm, 'boom', true), inRealm(realm, 'boom'))).toBe(false)
  })

  test('plain objects still compare by their keys', () => {
    const realm = newRealm()
    withRealm(realm, () => {
      expect(equals({ a: 1, b: 2 }, { a: 1 })).toBe(false)
      expect(equals({ a: 1 }, { a: 1 })).toBe(true)
    })
  })

  test("createExpect's realm option wires the reader, and a createExpect without one clears it", () => {
    const realm = newRealm()
    try {
      const { expect: engineExpect } = testEngine({ realm: () => realm })
      engineExpect(inRealm(realm, 'boom', true)).toEqual(inRealm(realm, 'boom'))
      testEngine()
      // The stale reader is gone: a file-realm Error compares by own properties again.
      expect(equals(inRealm(realm, 'boom', true), inRealm(realm, 'boom'))).toBe(false)
    } finally {
      useRealmReader(undefined)
    }
  })
})

describe('no realm option', () => {
  test("a failure is MatcherResultError, or the table's named subclass of it", () => {
    const plain = thrownBy(() => testEngine().expect(1).toBe(2))
    assert.equal((plain as Error).constructor, MatcherResultError)
    const { expect } = testEngine({
      table: { ...testTable(), errorClassName: 'NamedAssertionError' },
    })
    const named = thrownBy(() => expect(1).toBe(2))
    assert.ok(named instanceof MatcherResultError)
    assert.equal((named as Error).constructor.name, 'NamedAssertionError')
    assert.deepEqual(Object.keys(named as object), ['matcherResult'])
  })

  test("the state is the worker's Object", () => {
    const { expect } = testEngine()
    assert.equal(Object.getPrototypeOf(expect.getState()), Object.prototype)
  })
})
