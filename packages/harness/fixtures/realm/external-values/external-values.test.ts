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

import * as values from 'realm-values'

test('reads what a package returns (external-values.txt)', () => {
  ;(globalThis as { __realmProbe?: string }).__realmProbe = 'set by the test'
  capture('external-values.txt', {
    'its [] is an Array': values.array() instanceof Array,
    'its {} is an Object': values.object() instanceof Object,
    'its new Error() is an Error': values.error() instanceof Error,
    'an instance of its class is an Object': new values.Klass() instanceof Object,
    'its class is a Function': values.Klass instanceof Function,
    "its Array is the test's": values.arrayClass === Array,
    'it reads the global the test set': values.readGlobal() === 'set by the test',
  })
})
