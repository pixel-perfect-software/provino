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

// What kind of property `key` is on the global, read without running a getter.
const kind = (key: string): string => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, key)
  if (descriptor === undefined) return 'absent'
  const flags = `${descriptor.writable === true ? 'w' : '-'}${descriptor.enumerable === true ? 'e' : '-'}${descriptor.configurable === true ? 'c' : '-'}`
  return `${'value' in descriptor ? 'data' : 'accessor'} ${flags}`
}

const read = (key: string): unknown => Reflect.get(globalThis, key)

test('reads the environment options off the global (environment-options.txt)', () => {
  const nested = read('nested')
  capture('environment-options.txt', {
    answer: `${kind('answer')} ${JSON.stringify(read('answer'))}`,
    nested: `${kind('nested')} ${JSON.stringify(nested)}`,
    'nested is an Object': nested instanceof Object,
    'nested is a plain object': typeof nested === 'object' && nested !== null,
    shared: `${kind('shared')} ${JSON.stringify(read('shared'))}`,
    fetch: `${kind('fetch')} ${typeof read('fetch')} ${typeof read('fetch') === 'string' ? JSON.stringify(read('fetch')) : ''}`,
    process: `${kind('process')} ${typeof read('process')}`,
    customExportConditions: `${kind('customExportConditions')} ${JSON.stringify(read('customExportConditions'))}`,
    'answer is an own key': Object.keys(globalThis).includes('answer'),
  })
})
