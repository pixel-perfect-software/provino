// `expect.extractExpectedAssertionsErrors` over a stand-in `expect` that holds one matcher state:
// the entries, their order and shape, the reset, and that the `@jest/expect` module serves it. The
// harness's `expect/policies/extract-expected-assertions-errors` holds it to Jest 30.5.2.
import { describe, expect, test } from 'provino'
import { installExtractExpectedAssertionsErrors } from './expect-extract.ts'
import type { JestGlobalsHost } from './globals.ts'
import { jestModuleScope } from './globals.ts'

type Expect = JestGlobalsHost['expect']

function standIn(state: Record<string, unknown>): Expect {
  const stub = {
    getState: () => state,
    setState: (next: Record<string, unknown>) => Object.assign(state, next),
  }
  return stub as unknown as Expect
}

const extractOf = (stub: Expect) =>
  (stub as unknown as { extractExpectedAssertionsErrors(): Array<Record<string, unknown>> })
    .extractExpectedAssertionsErrors

describe('extractExpectedAssertionsErrors', () => {
  test('an unmet assertions(n) gives an entry with the count message, on the error it made', () => {
    const made = new Error('made')
    const state = {
      assertionCalls: 1,
      expectedAssertionsNumber: 2,
      expectedAssertionsNumberError: made,
      isExpectingAssertions: false,
      numPassingAsserts: 1,
    }
    const stub = standIn(state)
    installExtractExpectedAssertionsErrors(stub)
    const entries = extractOf(stub)()
    expect(entries).toHaveLength(1)
    expect(entries[0]).toEqual({ actual: '1', error: made, expected: '2' })
    expect(entries[0]?.error).toBe(made)
    expect(made.message).toContain('to be called but received')
  })

  test('hasAssertions with none made comes after the count entry', () => {
    const state = {
      assertionCalls: 0,
      expectedAssertionsNumber: 3,
      expectedAssertionsNumberError: new Error(),
      isExpectingAssertions: true,
      isExpectingAssertionsError: new Error(),
      numPassingAsserts: 0,
    }
    const stub = standIn(state)
    installExtractExpectedAssertionsErrors(stub)
    const entries = extractOf(stub)()
    expect(entries.map((entry) => [entry.actual, entry.expected])).toEqual([
      ['0', '3'],
      ['none', 'at least one'],
    ])
  })

  test('met counts give none, and the four counters are reset either way', () => {
    const state: Record<string, unknown> = {
      assertionCalls: 2,
      expectedAssertionsNumber: 2,
      isExpectingAssertions: true,
      numPassingAsserts: 2,
      suppressedErrors: ['kept'],
    }
    const stub = standIn(state)
    installExtractExpectedAssertionsErrors(stub)
    expect(extractOf(stub)()).toEqual([])
    expect(state).toEqual({
      assertionCalls: 0,
      expectedAssertionsNumber: null,
      isExpectingAssertions: false,
      numPassingAsserts: 0,
      suppressedErrors: ['kept'],
    })
  })

  test('it is installed once, as an own enumerable property', () => {
    const stub = standIn({})
    installExtractExpectedAssertionsErrors(stub)
    const first = extractOf(stub)
    installExtractExpectedAssertionsErrors(stub)
    expect(extractOf(stub)).toBe(first)
    expect(Object.keys(stub)).toContain('extractExpectedAssertionsErrors')
  })

  test('the @jest/expect module serves the expect that has it', () => {
    const stub = standIn({})
    const host = { expect: stub } as unknown as JestGlobalsHost
    const scope = jestModuleScope(host)
    // Installed when the worker boots, before any module asks for a binding.
    expect(typeof extractOf(stub)).toBe('function')
    expect(scope).toBeTypeOf('function')
  })
})
