/** @provino-isolate realm */
import { EventEmitter } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, parse } from 'node:path'
import { types } from 'node:util'

// One line per check, in the order given, in a file next to this one.
const capture = (name: string, checks: Record<string, unknown>): void => {
  writeFileSync(
    join(__dirname, name),
    `${Object.entries(checks)
      .map(([check, value]) => `${check}: ${String(value)}`)
      .join('\n')}\n`,
  )
}

test('reads what builtins return (builtin-values.txt)', () => {
  let fsError: unknown
  try {
    readFileSync(join(__dirname, 'does-not-exist.txt'))
  } catch (error) {
    fsError = error
  }
  capture('builtin-values.txt', {
    'an fs error is an Error': fsError instanceof Error,
    'an fs error is a native error': types.isNativeError(fsError),
    'a new EventEmitter is an Object': new EventEmitter() instanceof Object,
    'path.parse() is an Object': parse('/a/b.txt') instanceof Object,
    'structuredClone({}) is an Object': structuredClone({}) instanceof Object,
    'structuredClone([]) is an Array': structuredClone([]) instanceof Array,
    "new TextEncoder().encode('') is a Uint8Array":
      new TextEncoder().encode('') instanceof Uint8Array,
    "Buffer.from('a') is a Uint8Array": Buffer.from('a') instanceof Uint8Array,
    'process.memoryUsage() is an Object': process.memoryUsage() instanceof Object,
    'process.argv is an Array': process.argv instanceof Array,
  })
})
