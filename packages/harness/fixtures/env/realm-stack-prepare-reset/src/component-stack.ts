// A component-stack read as a UI library's development build makes one: keep the formatter,
// clear it, read a stack, put the formatter back.
import { kindOf } from './kinds.ts'

/** Where a reader is, by the frames its stack names. */
export interface Caller {
  readonly kind: string
  readonly stack: string | undefined
}

type Formatter = typeof Error.prepareStackTrace

export function readWithFormatterCleared(): Caller {
  const formatter: Formatter = Error.prepareStackTrace
  ;(Error as { prepareStackTrace?: unknown }).prepareStackTrace = undefined
  try {
    return {
      kind: kindOf('component'),
      stack: new Error('component').stack,
    }
  } finally {
    Error.prepareStackTrace = formatter
  }
}
