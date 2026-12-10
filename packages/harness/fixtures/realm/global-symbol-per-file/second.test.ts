/** @provino-isolate realm */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

// biome-ignore lint/style/useNodejsImportProtocol: the bare specifier is what this file takes the builtin by
const vm = require('vm') as typeof import('node:vm')
const there = <T>(code: string): T => vm.runInThisContext(code) as T

// One line per check, in the order given, in a file next to this one.
const capture = (name: string, checks: Record<string, unknown>): void => {
  writeFileSync(
    join(__dirname, name),
    `${Object.entries(checks)
      .map(([check, value]) => `${check}: ${String(value)}`)
      .join('\n')}\n`,
  )
}

// A package that keeps a process-wide singleton under a `Symbol.for` key of the global.
const KEY = Symbol.for('provino.realm.singleton')

test('reads, then sets, a Symbol.for key of the global (second.txt)', () => {
  const global = globalThis as Record<symbol, unknown>
  capture('second.txt', {
    "another file's value under the key": global[KEY] !== undefined,
    'Symbol.for is one registry with the main context':
      KEY === there('Symbol.for("provino.realm.singleton")'),
  })
  global[KEY] = 'second'
})
