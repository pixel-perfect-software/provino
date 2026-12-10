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

test('reads what createMockFromModule makes (automock-values.txt)', () => {
  const mocked = jest.createMockFromModule<typeof import('./subject')>('./subject')
  capture('automock-values.txt', {
    'an object is an Object': mocked.shape instanceof Object,
    'a nested object is an Object': mocked.shape.nested instanceof Object,
    'an array is an Array': mocked.shape.list instanceof Array,
    'an array passes Array.isArray': Array.isArray(mocked.shape.list),
    'a regular expression is a RegExp': mocked.shape.pattern instanceof RegExp,
    'a date is a Date': mocked.shape.when instanceof Date,
    'a method is a Function': mocked.shape.call instanceof Function,
    'a method is a mock': jest.isMockFunction(mocked.shape.call),
    'a class is a Function': mocked.Thing instanceof Function,
    'an instance is an Object': new mocked.Thing() instanceof Object,
  })
})
