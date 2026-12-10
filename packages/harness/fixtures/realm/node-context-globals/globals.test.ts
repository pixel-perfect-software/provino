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

// Names every supported Node has, Node's and the runner's: the kind of property each is.
const NAMES = [
  'AbortController',
  'Array',
  'Blob',
  'Buffer',
  'Error',
  'EventTarget',
  'Promise',
  'TextEncoder',
  'URL',
  'WebAssembly',
  'clearImmediate',
  'console',
  'crypto',
  'describe',
  'expect',
  'fetch',
  'global',
  'navigator',
  'performance',
  'process',
  'queueMicrotask',
  'setImmediate',
  'setTimeout',
  'structuredClone',
  'test',
]

function kindOf(name: string): string {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name)
  if (descriptor === undefined) return 'absent'
  const parts = ['value' in descriptor ? 'data' : 'accessor']
  if (descriptor.writable === true) parts.push('writable')
  if (descriptor.configurable === true) parts.push('configurable')
  if (descriptor.enumerable === true) parts.push('enumerable')
  return parts.join(' ')
}

test('reads the global (globals.txt)', () => {
  capture('globals.txt', {
    'global is globalThis': global === globalThis,
    "Buffer is the main context's": Buffer === there('Buffer'),
    "ArrayBuffer is the main context's": ArrayBuffer === there('ArrayBuffer'),
    "Uint8Array is the main context's": Uint8Array === there('Uint8Array'),
    "Array is the main context's": Array === there('Array'),
    "Object is the main context's": Object === there('Object'),
    "Error is the main context's": Error === there('Error'),
    "Promise is the main context's": Promise === there('Promise'),
    "Function is the main context's": Function === there('Function'),
    "process is the main context's": process === there('process'),
    "setTimeout is the main context's": setTimeout === there('setTimeout'),
    'Error.stackTraceLimit': Error.stackTraceLimit,
    "the main context's Error.stackTraceLimit": there('Error.stackTraceLimit'),
    'Symbol.dispose is a symbol': typeof Symbol.dispose === 'symbol',
    'Symbol.asyncDispose is a symbol': typeof Symbol.asyncDispose === 'symbol',
    "the global's prototype is Object.prototype":
      Object.getPrototypeOf(globalThis) === Object.prototype,
    "the global's prototype is the main context's Object.prototype":
      Object.getPrototypeOf(globalThis) === there('Object.prototype'),
    "the global's tag": Object.prototype.toString.call(globalThis),
    ...Object.fromEntries(NAMES.map((name) => [name, kindOf(name)])),
  })
})
