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

test("reads a mock function's records (mock-values.txt)", () => {
  const fn = jest.fn((value: number) => value)
  fn(1)
  const subject = { method: (): number => 1 }
  const spy = jest.spyOn(subject, 'method')
  let strict = true
  try {
    expect(fn.mock.calls).toStrictEqual([[1]])
  } catch {
    strict = false
  }
  capture('mock-values.txt', {
    'mock is an Object': fn.mock instanceof Object,
    'mock.calls is an Array': fn.mock.calls instanceof Array,
    'a call is an Array': fn.mock.calls[0] instanceof Array,
    'mock.results is an Array': fn.mock.results instanceof Array,
    'a result is an Object': fn.mock.results[0] instanceof Object,
    'mock.contexts is an Array': fn.mock.contexts instanceof Array,
    'mock.instances is an Array': fn.mock.instances instanceof Array,
    'a spy is a Function': spy instanceof Function,
    'toStrictEqual(fn.mock.calls, [[1]]) passes': strict,
  })
})
