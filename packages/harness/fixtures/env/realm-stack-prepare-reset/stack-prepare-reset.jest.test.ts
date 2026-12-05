import type { Caller } from './src/component-stack.ts'
import {
  // the helper clears Error.prepareStackTrace around its read
  readWithFormatterCleared,
} from './src/component-stack.ts'
import { kindOf } from './src/kinds.ts'

type Settable = { prepareStackTrace?: unknown }

/** The `line:column` of the first frame of `stack` in `file`. */
function frameIn(stack: unknown, file: string): string | undefined {
  for (const line of String(stack).split('\n')) {
    const match = new RegExp(`${file.replace('.', '\\.')}:(\\d+:\\d+)\\)?$`).exec(line)
    if (match !== null) return match[1]
  }
  return undefined
}

const HERE = 'stack-prepare-reset.jest.test.ts'

/** `value` as Error.prepareStackTrace while `read` runs, then the formatter put back. */
function withFormatter<T>(value: unknown, read: () => T): T {
  const formatter = Error.prepareStackTrace
  ;(Error as Settable).prepareStackTrace = value
  try {
    return read()
  } finally {
    Error.prepareStackTrace = formatter
  }
}

test('a stack read while Error.prepareStackTrace is undefined is at the place in the file', () => {
  const stack = withFormatter(undefined, () => new Error(kindOf('undefined')).stack)
  expect(frameIn(stack, HERE)).toBe('33:48')
})

test('a stack read while Error.prepareStackTrace is null is at the place in the file', () => {
  const stack = withFormatter(null, () => new Error(kindOf('null')).stack)
  expect(frameIn(stack, HERE)).toBe('38:43')
})

test('a helper that clears the formatter around its read sees its own place and its caller’s', () => {
  const caller: Caller = readWithFormatterCleared()
  expect(caller.kind).toBe('kind:component')
  expect(frameIn(caller.stack, 'component-stack.ts')).toBe('19:14')
  expect(frameIn(caller.stack, HERE)?.split(':')[0]).toBe('43')
})

test('once the formatter is put back, a stack is at the place in the file', () => {
  withFormatter(undefined, () => new Error('cleared'))
  const stack = new Error(kindOf('restored')).stack
  expect(frameIn(stack, HERE)).toBe('51:17')
})

test('an error made while the formatter is cleared and read after it is put back', () => {
  const made = withFormatter(undefined, () => new Error(kindOf('late')))
  expect(frameIn(made.stack, HERE)).toBe('56:47')
})

test('a formatter of the test’s own gets structured call sites', () => {
  const sites = withFormatter(
    (_error: Error, frames: readonly unknown[]) => frames,
    () => new Error('sites').stack as unknown,
  )
  expect(Array.isArray(sites)).toBe(true)
  const first = (sites as readonly { getLineNumber?: unknown; getFileName?: unknown }[])[0]
  expect(typeof first?.getLineNumber).toBe('function')
  expect(typeof first?.getFileName).toBe('function')
})
