// The `Error.stackTraceLimit` a worker sets (`OrchestratorPolicy.stackTraceLimit`): held until the
// last worker in the process is undone, whatever the order, and given back only when it is still
// the worker's.
import { afterEach, describe, expect, it } from 'provino'
import { setStackTraceLimit } from './process-globals.ts'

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
