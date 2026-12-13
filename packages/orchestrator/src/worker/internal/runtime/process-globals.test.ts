// The `Error.stackTraceLimit` a worker sets (`OrchestratorPolicy.stackTraceLimit`): held until the
// last worker in the process is undone, whatever the order, and given back only when it is still
// the worker's.
import { afterEach, describe, expect, it } from 'provino'
import {
  PROCESS_SLOTS,
  putSlots,
  removeSlots,
  restoreDescriptor,
  setStackTraceLimit,
  slotDescriptorsOf,
  slotValues,
} from './process-globals.ts'

const ORIGINAL = Error.stackTraceLimit

afterEach(() => {
  Error.stackTraceLimit = ORIGINAL
})

describe('setStackTraceLimit', () => {
  it('sets the limit, and its undo puts the process’s own back', () => {
    const undo = setStackTraceLimit(ORIGINAL + 90)
    expect(Error.stackTraceLimit).toBe(ORIGINAL + 90)
    undo()
    expect(Error.stackTraceLimit).toBe(ORIGINAL)
    undo()
    expect(Error.stackTraceLimit).toBe(ORIGINAL)
  })

  it('two workers undone in the order they started: the limit holds until the last', () => {
    const first = setStackTraceLimit(ORIGINAL + 90)
    const second = setStackTraceLimit(ORIGINAL + 90)
    first()
    expect(Error.stackTraceLimit).toBe(ORIGINAL + 90)
    second()
    expect(Error.stackTraceLimit).toBe(ORIGINAL)
  })

  it('two workers undone out of order: the limit holds until the last, then the process’s own', () => {
    const first = setStackTraceLimit(ORIGINAL + 90)
    const second = setStackTraceLimit(ORIGINAL + 90)
    second()
    expect(Error.stackTraceLimit).toBe(ORIGINAL + 90)
    first()
    expect(Error.stackTraceLimit).toBe(ORIGINAL)
  })

  it('leaves a limit a test changed since', () => {
    const undo = setStackTraceLimit(ORIGINAL + 90)
    Error.stackTraceLimit = ORIGINAL + 1
    undo()
    expect(Error.stackTraceLimit).toBe(ORIGINAL + 1)
  })
})

describe('removeSlots and putSlots', () => {
  const [, lazy] = PROCESS_SLOTS
  /** A plain object standing in for a global, with one project's slots on it. */
  function installed(target: object, values: readonly object[]): void {
    PROCESS_SLOTS.forEach((key, at) => {
      const value = values[at]
      if (value !== undefined) Reflect.defineProperty(target, key, { value, configurable: true })
    })
  }

  it("takes one project's slots off and puts another's on", () => {
    const target = {}
    const a = [{ a: 'matchers' }, { a: 'lazy' }]
    const b = [{ b: 'matchers' }, { b: 'lazy' }, { b: 'api' }]
    installed(target, a)
    const fromA = slotDescriptorsOf(a, target)
    for (const key of PROCESS_SLOTS) Reflect.deleteProperty(target, key)
    installed(target, b)
    const fromB = slotDescriptorsOf(b, target)
    removeSlots(fromB, target)
    putSlots(fromA, target)
    expect(slotValues(target)).toEqual([a[0], a[1], undefined])
    removeSlots(fromA, target)
    putSlots(fromB, target)
    expect(slotValues(target)).toEqual(b)
  })

  it('leaves a slot that holds another value than the one it takes off', () => {
    const target = {}
    const a = [{ a: 'matchers' }]
    installed(target, a)
    const fromA = slotDescriptorsOf(a, target)
    const other = { other: 'matchers' }
    installed(target, [other])
    removeSlots(fromA, target)
    expect(slotValues(target)[0]).toBe(other)
  })

  it("names only the slots that hold one of the project's values", () => {
    const target = {}
    const mine = { mine: 'lazy' }
    installed(target, [{ outer: 'matchers' }, mine])
    expect(slotDescriptorsOf([mine], target).map(([key]) => key)).toEqual([lazy])
  })
})

describe('restoreDescriptor', () => {
  it('defines the key with the descriptor it was given, or deletes it for none', () => {
    const target: Record<string, unknown> = { kept: 1 }
    const descriptor = Object.getOwnPropertyDescriptor(target, 'kept')
    target.kept = 2
    restoreDescriptor(target, 'kept', descriptor)
    expect(target.kept).toBe(1)
    restoreDescriptor(target, 'kept', undefined)
    expect(Object.hasOwn(target, 'kept')).toBe(false)
  })
})
