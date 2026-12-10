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

test('reads a required JSON module (json-values.txt)', () => {
  const data = require('./data.json') as { list: number[]; nested: object }
  capture('json-values.txt', {
    'the module is an Object': data instanceof Object,
    'an array in it is an Array': data.list instanceof Array,
    'an object in it is an Object': data.nested instanceof Object,
    "its prototype is the test's Object.prototype":
      Object.getPrototypeOf(data) === Object.prototype,
  })
})
