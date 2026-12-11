/** @provino-isolate realm */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

// One line per check, in the order given, in a file next to this one.
const capture = (name: string, checks: Record<string, unknown>): void => {
  writeFileSync(
    join(__dirname, name),
    `${Object.entries(checks)
      .map(([check, value]) => `${check}: ${String(value)}`)
      .join('\n')}\n`,
  )
}

/** Whether `fn` throws. */
const throws = (fn: () => void): boolean => {
  try {
    fn()
    return false
  } catch {
    return true
  }
}

test('compares Errors by message, whatever their own properties (error-equality.txt)', () => {
  const received = Object.assign(new Error('boom'), {
    digest: 'test-error-digest',
    environmentName: 'Server',
    name: 'Error',
  })
  const expected = new Error('boom')
  const other = new Error('bang')
  capture('error-equality.txt', {
    'the received error is an Error': received instanceof Error,
    'toEqual an Error with the same message': !throws(() => expect(received).toEqual(expected)),
    'toStrictEqual an Error with the same message': !throws(() =>
      expect(received).toStrictEqual(expected),
    ),
    'toEqual an Error with another message': !throws(() => expect(received).toEqual(other)),
    'toEqual plain objects with other keys': !throws(() =>
      expect({ a: 1, b: 2 }).toEqual({ a: 1 }),
    ),
  })
})
