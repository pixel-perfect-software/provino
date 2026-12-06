// The test API's shape (`apiShape`) and its argument checks (`collect.names`, `collect.messages`,
// and the order: every argument is checked before the call asks whether a test is running, as
// jest-circus checks them synchronously and the nesting later). Jest's values are held to
// `facade/test-api-shape` by `provino`'s `jest-test-api.test.ts`.
import {
  type BehaviourLoader,
  createBehaviourLoader,
  isModuleRef,
  moduleRef,
} from '@provino/policy'
import type { AnyFunction, Behaviour, CollectErrorInfo, FormatCollectError } from '@provino/types'
import { describe, expect, test } from 'provino'
import { type CoreOverrides, runScript, type Script } from '../internal/test-support.ts'

const REF = moduleRef<FormatCollectError>('test:format-collect-error', 'formatCollectError')

/** A loader that answers `REF` with a formatter recording what it was asked. */
function withFormatter(seen: CollectErrorInfo[]): BehaviourLoader {
  const real = createBehaviourLoader()
  const format: FormatCollectError = (info) => {
    seen.push(info)
    return `worded ${info.kind} ${info.subject}`
  }
  return {
    async load<Fn extends AnyFunction>(behaviour: Behaviour<Fn>): Promise<Fn> {
      if (isModuleRef(behaviour) && behaviour.module === REF.module) return format as unknown as Fn
      return real.load(behaviour)
    },
  }
}

/** Every member path of `value` to `depth`, as `Object.keys` lists them. */
function members(path: string, value: unknown, depth: number): string[] {
  if (
    depth === 0 ||
    (typeof value !== 'function' && (typeof value !== 'object' || value === null))
  ) {
    return []
  }
  return Object.keys(value as object).flatMap((key) => [
    `${path}.${key}`,
    ...members(`${path}.${key}`, (value as Record<string, unknown>)[key], depth - 1),
  ])
}

/** What a call threw: its name, code and message. */
function thrown(call: () => unknown): { name: string; code: unknown; message: string } | undefined {
  try {
    call()
    return undefined
  } catch (error) {
    const { name, message, code } = error as Error & { code?: unknown }
    return { name, code, message }
  }
}

/** The tree of a Jest-like API: a few modifiers, each with `each`. */
const SHAPE = [
  'test.todo',
  'test.each',
  'test.only',
  'test.only.each',
  'test.concurrent',
  'test.concurrent.only',
  'describe.each',
  'describe.skip',
  'describe.skip.each',
]

describe('apiShape', () => {
  test('null: every modifier gives the whole API again, with each, for, skipIf and runIf', async () => {
    const shape: string[][] = []
    await runScript(
      ({ test, describe }) => {
        shape.push(members('test', test, 3), members('describe', describe, 2))
      },
      { definitions: { extendApi: 'absent' } },
    )
    const [testMembers = [], describeMembers = []] = shape
    expect(testMembers).toContain('test.only.only.only')
    expect(testMembers).toContain('test.skip.fails.skipIf')
    expect(testMembers.filter((path) => !path.includes('.', 5))).toEqual(
      [
        'only',
        'skip',
        'todo',
        'concurrent',
        'fails',
        'failing',
        'skipIf',
        'runIf',
        'each',
        'for',
      ].map((name) => `test.${name}`),
    )
    expect(describeMembers).toContain('describe.concurrent.todo')
  })

  test('a list: each node has exactly the members listed under it, in order, so the tree ends', async () => {
    const shape: string[][] = []
    await runScript(
      ({ test, describe }) => {
        shape.push(members('test', test, 10), members('describe', describe, 10))
      },
      { apiShape: SHAPE, definitions: { extendApi: 'absent' } },
    )
    expect(shape.flat()).toEqual(SHAPE)
  })

  test('a list: the members it keeps still register as their modifiers do', async () => {
    const run = await runScript(
      ({ test, describe }) => {
        test.only('focused', () => {})
        test('left out', () => {})
        test.todo('later')
        test.only.each([[1], [2]])('row %s', () => {})
        describe.skip('skipped', () => {
          test('inside', () => {})
        })
      },
      { apiShape: SHAPE },
    )
    expect(run.states).toEqual({
      focused: 'pass',
      'left out': 'skip',
      later: 'todo',
      'row 1': 'pass',
      'row 2': 'pass',
      'skipped > inside': 'skip',
    })
  })

  test('a list that names no member of the API fails the file', async () => {
    const run = await runScript(() => {}, { apiShape: ['test.only', 'test.sometimes'] }).catch(
      (error: unknown) => error,
    )
    expect(run).toMatchObject({ code: 'CORE_INVALID_ARGUMENT' })
    expect(String((run as Error).message)).toContain('"test.sometimes"')
  })
})

describe('collect.names', () => {
  const names: ReadonlyArray<readonly [string, unknown]> = [
    ['null', null],
    ['an object', {}],
    ['true', true],
    ['an anonymous function', [() => {}][0]],
  ]

  test('any: every value names a test, as its string or a function by its name', async () => {
    const run = await runScript(
      ({ test }) => {
        for (const [, name] of names) test(name as string, () => {})
      },
      { collect: { names: 'any' } },
    )
    expect(Object.keys(run.states)).toEqual(['null', '[object Object]', 'true', ''])
  })

  for (const [label, name] of names) {
    test(`descriptor: ${label} is refused`, async () => {
      const seen: Array<ReturnType<typeof thrown>> = []
      await runScript(
        ({ test, describe }) => {
          seen.push(thrown(() => test(name as string, () => {})))
          seen.push(thrown(() => describe(name as string, () => {})))
        },
        { collect: { names: 'descriptor' } },
      )
      expect(seen.map((error) => error?.code)).toEqual([
        'CORE_INVALID_ARGUMENT',
        'CORE_INVALID_ARGUMENT',
      ])
    })
  }

  test('descriptor: a string, a number, undefined and a named function are names', async () => {
    const run = await runScript(
      ({ test }) => {
        test('text', () => {})
        test(7 as unknown as string, () => {})
        test(undefined as unknown as string, () => {})
        test(function named() {} as unknown as string, () => {})
      },
      { collect: { names: 'descriptor' } },
    )
    // An integer key comes first in an object's own keys.
    expect(Object.keys(run.states)).toEqual(['7', 'text', 'undefined', 'named'])
  })

  test('descriptor: a todo whose name is no string is a todo error first (todoWithFn: throw)', async () => {
    const seen: Array<ReturnType<typeof thrown>> = []
    await runScript(
      ({ test }) => {
        seen.push(thrown(() => (test.todo as (name?: unknown) => void)()))
        seen.push(thrown(() => test.todo([() => {}][0] as unknown as string)))
      },
      { collect: { names: 'descriptor', todoWithFn: 'throw' } },
    )
    expect(seen.map((error) => error?.code)).toEqual(['CORE_TODO_WITH_FN', 'CORE_TODO_WITH_FN'])
  })
})

/** Each bad call, as a script step that records what it threw. */
const BAD_CALLS: ReadonlyArray<readonly [string, Script]> = [
  ['a hook given a string', ({ beforeEach }) => beforeEach('x' as unknown as () => void)],
  ['a test with no function', ({ test }) => test('t')],
  ['a test given a string', ({ test }) => test('t', 'x' as unknown as () => void)],
  ['a describe with no body', ({ describe }) => describe('d')],
  ['a todo given a function', ({ test }) => test.todo('t', () => {})],
]
const STRICT: CoreOverrides = {
  missingTestFn: 'throw',
  collect: { nestedInTest: 'fail-test', todoWithFn: 'throw', names: 'descriptor' },
}

describe('argument checks come before the nesting check', () => {
  for (const [label, call] of BAD_CALLS) {
    test(`${label} inside a running test throws its argument error under fail-test`, async () => {
      const seen: Array<ReturnType<typeof thrown>> = []
      const run = await runScript((api, step, runtime) => {
        api.test('outer', () => {
          seen.push(thrown(() => call(api, step, runtime)))
        })
      }, STRICT)
      expect(seen).toHaveLength(1)
      expect(seen[0]?.code).not.toBe('CORE_NESTED_REGISTRATION')
      expect(seen[0]?.code).toBeTypeOf('string')
      expect(run.states).toEqual({ outer: 'pass' })
    })
  }
})

describe('collect.messages', () => {
  test('null: core words the error, on a CoreError', async () => {
    const seen: Array<ReturnType<typeof thrown>> = []
    await runScript(
      ({ beforeEach }) => {
        seen.push(thrown(() => beforeEach('x' as unknown as () => void)))
      },
      { collect: { messages: null } },
    )
    expect(seen).toEqual([
      {
        name: 'CoreError',
        code: 'CORE_INVALID_ARGUMENT',
        message: '"beforeEach" expects a function, got string',
      },
    ])
  })

  test('a ref words every argument error, on a plain Error that keeps the code', async () => {
    const infos: CollectErrorInfo[] = []
    const seen: Array<ReturnType<typeof thrown>> = []
    await runScript(
      (api, step, runtime) => {
        for (const [, call] of BAD_CALLS) seen.push(thrown(() => call(api, step, runtime)))
        seen.push(thrown(() => api.test(null as unknown as string, () => {})))
      },
      { ...STRICT, collect: { ...STRICT.collect, messages: REF } },
      { behaviours: withFormatter(infos) },
    )
    expect(seen).toEqual([
      { name: 'Error', code: 'CORE_INVALID_ARGUMENT', message: 'worded invalid-fn hook' },
      { name: 'Error', code: 'CORE_MISSING_TEST_FN', message: 'worded missing-fn test' },
      { name: 'Error', code: 'CORE_INVALID_ARGUMENT', message: 'worded invalid-fn test' },
      { name: 'Error', code: 'CORE_MISSING_TEST_FN', message: 'worded missing-fn describe' },
      { name: 'Error', code: 'CORE_TODO_WITH_FN', message: 'worded todo-arguments test' },
      { name: 'Error', code: 'CORE_INVALID_ARGUMENT', message: 'worded invalid-name test' },
    ])
    expect(infos.map((info) => info.received)).toEqual([
      'x',
      undefined,
      'x',
      undefined,
      expect.any(Function),
      null,
    ])
  })
})
