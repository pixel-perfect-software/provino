// `serializeError` turns anything thrown into plain data that can cross a thread; the error
// classes carry stable names and codes.
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import type { SerializedError } from '@provino/types'
import { describe, test } from 'provino'
import {
  AroundHookMultipleCallsError,
  AroundHookSetupError,
  AroundHookTeardownError,
  CoreError,
  serializeError,
} from './errors.ts'

describe('serializeError of an Error', () => {
  test('keeps the name, message and stack', () => {
    const error = new RangeError('out of range')
    const serialized = serializeError(error)
    assert.equal(serialized.name, 'RangeError')
    assert.equal(serialized.message, 'out of range')
    assert.equal(serialized.stack, error.stack)
  })

  test('leaves out the fields the error does not have', () => {
    const serialized = serializeError(new Error('plain'))
    assert.deepEqual(Object.keys(serialized).sort(), ['message', 'name', 'stack'])
  })

  test('keeps a string code, as on a CoreError', () => {
    const serialized = serializeError(new CoreError('CORE_TIMEOUT', 'too slow'))
    assert.equal(serialized.code, 'CORE_TIMEOUT')
    assert.equal(serialized.name, 'CoreError')
  })

  test('keeps a string code a library put on a plain Error', () => {
    const serialized = serializeError(Object.assign(new Error('x'), { code: 'ENOENT' }))
    assert.equal(serialized.code, 'ENOENT')
  })

  test('drops a code that is not a string', () => {
    const serialized = serializeError(Object.assign(new Error('x'), { code: 2 }))
    assert.equal('code' in serialized, false)
  })

  test('has no stack when reading it throws', () => {
    const error = new Error('x')
    Object.defineProperty(error, 'stack', {
      get() {
        throw new Error('no stack for you')
      },
    })
    const serialized = serializeError(error)
    assert.equal(serialized.message, 'x')
    assert.equal('stack' in serialized, false)
  })
})

describe('serializeError of a diff (B25b)', () => {
  test('a string diff on the error is kept, anything else is not', () => {
    const withDiff = Object.assign(new Error('expected 1 to be 2'), { diff: '- 2\n+ 1' })
    assert.equal(serializeError(withDiff).diff, '- 2\n+ 1')
    const withObject = Object.assign(new Error('x'), { diff: { expected: '2', actual: '1' } })
    assert.equal('diff' in serializeError(withObject), false)
    assert.equal('diff' in serializeError(new Error('none')), false)
  })
})

describe('serializeError of a failed assertion’s matcherResult', () => {
  const withResult = (matcherResult: unknown): Error =>
    Object.assign(new Error('expected 1 to be 2'), { matcherResult })

  test('copies only its name and pass', () => {
    const serialized = serializeError(
      withResult({ name: 'toBe', pass: false, message: 'm', actual: 1, expected: () => 2 }),
    )
    assert.deepEqual(serialized.matcherResult, { name: 'toBe', pass: false })
    assert.deepEqual(Object.keys(serialized.matcherResult ?? {}), ['name', 'pass'])
    assert.doesNotThrow(() => structuredClone(serialized))
  })

  test('is absent when the error has none', () => {
    assert.equal('matcherResult' in serializeError(new Error('x')), false)
  })

  test('is absent unless name is a string and pass a boolean', () => {
    for (const matcherResult of [
      undefined,
      null,
      'toBe',
      () => ({ name: 'toBe', pass: true }),
      {},
      { name: 'toBe' },
      { pass: true },
      { name: 3, pass: true },
      { name: 'toBe', pass: 'yes' },
    ]) {
      assert.equal(
        'matcherResult' in serializeError(withResult(matcherResult)),
        false,
        String(matcherResult),
      )
    }
  })

  test('is read from a cause as well', () => {
    const serialized = serializeError(
      new Error('outer', { cause: withResult({ name: 'toEqual', pass: false }) }),
    )
    assert.deepEqual(serialized.cause?.matcherResult, { name: 'toEqual', pass: false })
    assert.equal('matcherResult' in serialized, false)
  })

  test('never throws, however it is hostile', () => {
    const throwing = (): never => {
      throw new Error('trap')
    }
    const getter = new Error('x')
    Object.defineProperty(getter, 'matcherResult', { get: throwing })
    const fields = Object.defineProperties({}, { name: { get: throwing }, pass: { get: throwing } })
    const { proxy, revoke } = Proxy.revocable({ name: 'toBe', pass: true }, {})
    revoke()
    const hostile = new Proxy({ name: 'toBe', pass: true }, { get: throwing, has: throwing })
    for (const error of [getter, withResult(fields), withResult(proxy), withResult(hostile)]) {
      assert.equal('matcherResult' in serializeError(error), false)
    }
  })
})

describe('serializeError details (Jest’s failureDetails)', () => {
  test('an assertion error carries its matcherResult as JSON', () => {
    const matcherResult = {
      actual: 1,
      expected: 2,
      message: 'expect(received).toBe(expected)',
      name: 'toBe',
      pass: false,
    }
    const error = Object.assign(new Error('expected'), { matcherResult })
    assert.deepEqual(serializeError(error).details, { matcherResult })
  })

  test('a bigint reads as its literal', () => {
    const error = Object.assign(new Error('big'), { matcherResult: { actual: 10n, pass: false } })
    assert.deepEqual(serializeError(error).details, {
      matcherResult: { actual: '10n', pass: false },
    })
  })

  test('a cyclic value has none', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    const serialized = serializeError(Object.assign(new Error('loop'), { cyclic }))
    assert.equal('details' in serialized, false)
    assert.equal(serialized.message, 'loop')
  })

  test('details past 64 KiB are dropped, so a huge actual or expected never crosses the thread', () => {
    const big = (size: number) =>
      Object.assign(new Error('huge'), { matcherResult: { actual: 'x'.repeat(size), pass: false } })
    assert.equal('details' in serializeError(big(100_000)), false)
    assert.equal(serializeError(big(100_000)).message, 'huge')
    assert.notEqual(serializeError(big(60_000)).details, undefined)
  })

  test('a plain error and a thrown string have none (Jest’s JSON for them is {})', () => {
    assert.equal('details' in serializeError(new Error('plain')), false)
    assert.equal('details' in serializeError('thrown'), false)
    assert.equal('details' in serializeError({ a: 1 }), false)
  })

  test('an error-like object is its own fields', () => {
    assert.deepEqual(serializeError({ message: 'm', code: 3 }).details, { message: 'm', code: 3 })
  })

  test('names which of name, message and stack the thrown value had as own enumerable fields', () => {
    class Named extends Error {
      constructor(message: string) {
        super(message)
        this.name = 'Named'
      }
    }
    const named = serializeError(Object.assign(new Named('m'), { extra: 1 }))
    assert.deepEqual(named.enumerableFields, ['name'])
    // A `toJSON` that writes `name` and `message` makes them own keys of the JSON, not of the error.
    const shaped = Object.assign(new Error('m'), {
      toJSON: () => ({ name: 'Shown', message: 'shown' }),
    })
    const serialized = serializeError(shaped)
    assert.deepEqual(serialized.details, { name: 'Shown', message: 'shown' })
    assert.equal('enumerableFields' in serialized, false)
  })

  test('only the top-level error has them, not a cause', () => {
    const cause = Object.assign(new Error('inner'), { extra: 1 })
    const serialized = serializeError(new Error('outer', { cause }))
    assert.equal('details' in serialized, false)
    assert.equal('details' in (serialized.cause ?? {}), false)
  })
})

describe('serializeError of a cause chain', () => {
  test('serializes each cause in turn', () => {
    const error = new Error('outer', {
      cause: new TypeError('middle', { cause: new Error('root') }),
    })
    const serialized = serializeError(error)
    assert.equal(serialized.cause?.name, 'TypeError')
    assert.equal(serialized.cause?.message, 'middle')
    assert.equal(serialized.cause?.cause?.message, 'root')
    assert.equal(serialized.cause?.cause?.cause, undefined)
  })

  test('serializes a cause that is not an error as an error with its string form', () => {
    const serialized = serializeError(new Error('outer', { cause: 'because' }))
    assert.deepEqual(serialized.cause, { name: 'Error', message: 'because', valueKind: 'string' })
  })

  test('says what kind of value a cause that is no error was', () => {
    const kinds = (cause: unknown): unknown => serializeError(new Error('outer', { cause })).cause
    assert.deepEqual(kinds(null), { name: 'Error', message: 'null', valueKind: 'other' })
    assert.deepEqual(kinds(42), { name: 'Error', message: '42', valueKind: 'other' })
    assert.equal((kinds({ reason: 'plain' }) as { valueKind?: string }).valueKind, 'other')
    assert.equal((kinds(new Error('inner')) as { valueKind?: string }).valueKind, undefined)
    const nested = serializeError(new Error('a', { cause: new Error('b', { cause: 7 }) }))
    assert.equal(nested.cause?.cause?.valueKind, 'other')
  })

  test('leaves the thrown value itself and a cause of undefined without a kind', () => {
    assert.equal('valueKind' in serializeError(null), false)
    assert.equal('valueKind' in serializeError('boom'), false)
    assert.equal('cause' in serializeError(new Error('m', { cause: undefined })), false)
  })

  test('stops on a cause that points back at the error', () => {
    const error = new Error('loop')
    error.cause = error
    let depth = 0
    for (let node = serializeError(error); node.cause !== undefined; node = node.cause) depth++
    assert.ok(depth < 20, `followed the loop ${depth} times`)
  })
})

describe('serializeError of an AggregateError', () => {
  test('serializes each error it holds', () => {
    const error = new AggregateError([new Error('a'), new TypeError('b'), 'c'], 'many')
    const serialized = serializeError(error)
    assert.equal(serialized.message, 'many')
    assert.deepEqual(
      serialized.errors?.map((inner) => [inner.name, inner.message]),
      [
        ['Error', 'a'],
        ['TypeError', 'b'],
        ['Error', 'c'],
      ],
    )
  })

  test('is clone-safe, causes and errors included', () => {
    const error = new AggregateError([new Error('a', { cause: 'x' })], 'many', { cause: 'y' })
    const serialized = serializeError(error)
    assert.deepEqual(structuredClone(serialized), serialized)
  })

  test('an AggregateError from another realm keeps its errors', () => {
    const foreign: unknown = runInNewContext('new AggregateError([new Error("a")], "many")')
    assert.equal(foreign instanceof AggregateError, false)
    assert.deepEqual(
      serializeError(foreign).errors?.map((inner) => inner.message),
      ['a'],
    )
  })

  test('an aggregate that holds itself is expanded once, not once per path', () => {
    const error = new AggregateError([], 'self')
    for (let index = 0; index < 4; index++) error.errors.push(error)
    const serialized = serializeError(error)
    assert.equal(countErrors(serialized), 5)
    assert.equal(serialized.errors?.[0]?.message, 'self')
  })

  test('an aggregate whose errors getter makes new ones on every read stops at a budget', () => {
    const fresh = (): AggregateError => {
      const error = new AggregateError([], 'fresh')
      Object.defineProperty(error, 'errors', { get: () => [fresh(), fresh(), fresh(), fresh()] })
      return error
    }
    const count = countErrors(serializeError(fresh()))
    assert.ok(count > 1 && count <= 1000, `serialized ${count} errors`)
  })
})

/** How many errors a serialized tree holds, causes and aggregated errors included. */
function countErrors(error: SerializedError): number {
  let count = 1
  if (error.cause !== undefined) count += countErrors(error.cause)
  for (const inner of error.errors ?? []) count += countErrors(inner)
  return count
}

describe('serializeError never throws', () => {
  test('for an error whose name and message getters throw', () => {
    const error = new Error('x')
    for (const key of ['name', 'message', 'code', 'cause', 'errors']) {
      Object.defineProperty(error, key, {
        get() {
          throw new Error(`no ${key}`)
        },
      })
    }
    const serialized = serializeError(error)
    assert.equal(serialized.name, 'Error')
    assert.equal(typeof serialized.message, 'string')
  })

  test('for a revoked proxy', () => {
    const { proxy, revoke } = Proxy.revocable(new Error('x'), {})
    revoke()
    assert.equal(serializeError(proxy).name, 'Error')
  })

  test('for a proxy whose every trap throws', () => {
    const fail = (): never => {
      throw new Error('trap')
    }
    const hostile = new Proxy(new Error('x'), {
      get: fail,
      has: fail,
      getPrototypeOf: fail,
      ownKeys: fail,
      getOwnPropertyDescriptor: fail,
    })
    assert.equal(serializeError(hostile).name, 'Error')
  })

  test('for an aggregate whose errors are a proxy that throws on read', () => {
    const error = new AggregateError([], 'many')
    Object.defineProperty(error, 'errors', {
      value: new Proxy([1, 2], {
        get() {
          throw new Error('trap')
        },
      }),
    })
    assert.equal(serializeError(error).message, 'many')
  })
})

describe('serializeError of a value that is not an error', () => {
  for (const [what, value, message] of [
    ['a string', 'boom', 'boom'],
    ['a number', 42, '42'],
    ['null', null, 'null'],
    ['undefined', undefined, 'undefined'],
    ['a symbol', Symbol('s'), 'Symbol(s)'],
    ['an object with no message', { reason: 1 }, '[object Object]'],
  ] as const) {
    test(`${what} becomes an Error whose message is its string form`, () => {
      assert.deepEqual(serializeError(value), { name: 'Error', message })
    })
  }

  test('an object whose toString throws still serializes', () => {
    const hostile = {
      toString() {
        throw new Error('no')
      },
    }
    assert.deepEqual(serializeError(hostile), { name: 'Error', message: '[object Object]' })
  })

  test('an error from another realm (anything with a message and a stack) keeps its name', () => {
    // Non-enumerable, as an `Error`'s own fields are (an enumerable field is a `details` entry).
    const foreign = Object.defineProperties(
      {},
      {
        name: { value: 'TypeError' },
        message: { value: 'from a vm' },
        stack: { value: 'TypeError: from a vm\n  at x' },
      },
    ) as { stack: string }
    assert.deepEqual(serializeError(foreign), {
      name: 'TypeError',
      message: 'from a vm',
      stack: foreign.stack,
    })
  })

  test('a message that is not a string is turned into one', () => {
    assert.equal(serializeError({ message: 42, stack: 's' }).message, '42')
  })
})

// An object that only has a `message` or a `stack` is no error, but it is read as one wherever a
// failure is described (jest-circus's `_getError`: a string `stack` or a truthy `message`), so what
// is printed is what the value holds, not its string form.
describe('serializeError of an object with only a message or a stack', () => {
  test('a stack alone is the stack, with no message', () => {
    const serialized = serializeError({ stack: 'S' })
    assert.equal(serialized.stack, 'S')
    assert.equal(serialized.message, '')
    assert.equal(serialized.name, 'Error')
  })

  test('a message alone is the message, with no stack', () => {
    const serialized = serializeError({ message: 'M' })
    assert.equal(serialized.message, 'M')
    assert.equal('stack' in serialized, false)
  })

  test('a message past the details limit, or beside a toJSON, is still the message', () => {
    const long = serializeError({ message: `long ${'x'.repeat(100_000)}` })
    assert.equal(long.message.length, 100_005)
    assert.equal('details' in long, false)
    const json = serializeError({ message: 'kept', toJSON: () => ({ other: 1 }) })
    assert.equal(json.message, 'kept')
    assert.deepEqual(json.details, { other: 1 })
  })

  test('a message that is not a string, or an empty one, is still the value’s string form', () => {
    assert.equal(serializeError({ message: 5 }).message, '[object Object]')
    assert.equal(serializeError({ message: '' }).message, '[object Object]')
    assert.equal(serializeError({ stack: 5 }).message, '[object Object]')
  })

  test('only the thrown value is read so, not a cause or an aggregate’s entry', () => {
    const serialized = serializeError(new Error('outer', { cause: { message: 'inner' } }))
    assert.equal(serialized.cause?.message, '[object Object]')
  })

  test('a field that can’t be read leaves the string form, as for any other value', () => {
    const throwing = Object.defineProperty({}, 'message', {
      get() {
        throw new Error('trap')
      },
      enumerable: true,
    })
    assert.equal(serializeError(throwing).message, '[object Object]')
  })
})

describe('the error classes', () => {
  test('a CoreError is an Error with a stable code', () => {
    const error = new CoreError('CORE_BUSY', 'busy', { cause: 'x' })
    assert.ok(error instanceof Error)
    assert.equal(error.code, 'CORE_BUSY')
    assert.equal(error.cause, 'x')
  })

  test('the around-hook errors are told apart by name', () => {
    assert.equal(new AroundHookSetupError('m').name, 'AroundHookSetupError')
    assert.equal(new AroundHookTeardownError('m').name, 'AroundHookTeardownError')
    assert.equal(new AroundHookMultipleCallsError('m').name, 'AroundHookMultipleCallsError')
  })
})
