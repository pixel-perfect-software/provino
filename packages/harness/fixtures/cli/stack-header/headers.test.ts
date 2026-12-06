import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const headers: Record<string, string> = {}

/** The stack's text above its first frame. */
function header(stack: unknown): string {
  const text = String(stack)
  const at = text.indexOf('\n    at ')
  return at === -1 ? text : text.slice(0, at)
}

/** An error with `change` made to it before its stack is first read. */
function changed(change: (error: Error) => void, message = 'm'): string {
  const error = new Error(message)
  change(error)
  return header(error.stack)
}

class NamedByField extends Error {
  override name = 'NamedByField'
}

afterAll(() => {
  writeFileSync(join(__dirname, 'headers.json'), `${JSON.stringify(headers, null, 2)}\n`)
})

test('the header of each error', () => {
  headers['an empty message'] = header(new Error('').stack)
  headers['no message'] = header(new Error().stack)
  headers['a message'] = header(new Error('boom').stack)
  headers['a multi-line message'] = header(new Error('first\nsecond').stack)
  headers['an AggregateError with an empty message'] = header(new AggregateError([], '').stack)
  headers['an AggregateError with a message'] = header(new AggregateError([], 'many').stack)
  headers['a TypeError with an empty message'] = header(new TypeError('').stack)
  headers['a name changed before the stack is read'] = changed((error) => {
    error.name = 'Renamed'
  })
  headers['an empty name'] = changed((error) => {
    error.name = ''
  })
  headers['a message changed before the stack is read'] = changed((error) => {
    error.message = 'changed'
  })
  headers['a message emptied before the stack is read'] = changed((error) => {
    error.message = ''
  })
  headers['a number message'] = changed((error) => {
    Reflect.set(error, 'message', 42)
  })
  headers['an object message'] = changed((error) => {
    Reflect.set(error, 'message', { a: 1 })
  })
  const late = new Error('m')
  void late.stack
  late.name = 'Late'
  headers['a name changed after the stack was read'] = header(late.stack)
  headers["a subclass's name field"] = header(new NamedByField('m').stack)
  let coded: unknown
  try {
    join(1 as unknown as string)
  } catch (error) {
    coded = error
  }
  headers["Node's coded error"] = header((coded as Error).stack)
  headers['a DOMException with an empty message'] = header(
    (new DOMException('', 'AbortError') as { stack?: unknown }).stack,
  )
  const plain: { stack?: unknown } = {}
  Error.captureStackTrace(plain)
  headers['a plain object given a stack'] = header(plain.stack)
})
