// A file in a realm of its own (`CreateExpectOptions.realm`, `StateSourceOptions.realm`): a failure's
// error and its `matcherResult`, and the matcher state, are that realm's objects; off it, nothing
// changes. The realm is a real vm context, as the worker's `realm` tier gives a file.
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { describe, expect, test } from 'provino'
import { MatcherResultError } from './expect.ts'
import { testEngine, testTable, testTask } from './internal/test-support.ts'
import type { ExpectRealm } from './state.ts'
import { equals } from './vendor/expect-utils/index.ts'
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
    return extra ? Object.assign(made, { digest: 'd', environmentName: 'Server' }) : made
  }

  test("two Errors of the file's realm are equal by message, whatever their own properties", () => {
    const realm = newRealm()
    useRealmReader(() => realm)
    try {
      expect(equals(inRealm(realm, 'boom', true), inRealm(realm, 'boom'))).toBe(true)
      expect(equals(inRealm(realm, 'boom', true), inRealm(realm, 'bang'))).toBe(false)
      // The worker's Error against the file's: each is accepted, as the worker's own are.
      expect(equals(inRealm(realm, 'boom', true), new Error('boom'))).toBe(true)
    } finally {
      useRealmReader(undefined)
    }
  })

  test('without a reader a file-realm Error falls through to the own-property comparison', () => {
    const realm = newRealm()
    expect(equals(inRealm(realm, 'boom', true), inRealm(realm, 'boom'))).toBe(false)
  })

  test('plain objects still compare by their keys', () => {
    const realm = newRealm()
    useRealmReader(() => realm)
    try {
      expect(equals({ a: 1, b: 2 }, { a: 1 })).toBe(false)
      expect(equals({ a: 1 }, { a: 1 })).toBe(true)
    } finally {
      useRealmReader(undefined)
    }
  })

  test("createExpect's realm option wires the reader", () => {
    const realm = newRealm()
    try {
      const { expect: engineExpect } = testEngine({ realm: () => realm })
      engineExpect(inRealm(realm, 'boom', true)).toEqual(inRealm(realm, 'boom'))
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
