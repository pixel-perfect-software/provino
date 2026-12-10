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

// A module exporting a function `f` (returns 42) and a one-entry table `t` holding it.
const BYTES = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7f, 0x03,
  0x02, 0x01, 0x00, 0x04, 0x04, 0x01, 0x70, 0x00, 0x01, 0x07, 0x09, 0x02, 0x01, 0x66, 0x00, 0x00,
  0x01, 0x74, 0x01, 0x00, 0x09, 0x07, 0x01, 0x00, 0x41, 0x00, 0x0b, 0x01, 0x00, 0x0a, 0x06, 0x01,
  0x04, 0x00, 0x41, 0x2a, 0x0b,
])

test('runs WebAssembly in the main context (vm-wasm-table.txt)', () => {
  const inMain = there<(bytes: Uint8Array) => Record<string, unknown>>(`(function (bytes) {
    const exports = new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports
    class OwnBuffer extends ArrayBuffer {}
    const isBuffer = (value) => value instanceof ArrayBuffer
    return {
      'there, an exported function is a Function': exports.f instanceof Function,
      'there, a table entry is a Function': exports.t.get(0) instanceof Function,
      'there, a table entry returns': exports.t.get(0)(),
      'there, a new Table is a WebAssembly.Table':
        new WebAssembly.Table({ initial: 1, element: 'anyfunc' }) instanceof WebAssembly.Table,
      'there, a memory buffer is an ArrayBuffer':
        new WebAssembly.Memory({ initial: 1 }).buffer instanceof ArrayBuffer,
      'there, a subclass instance is an ArrayBuffer': isBuffer(new OwnBuffer(1)),
      'there, a primitive is an ArrayBuffer': isBuffer(1),
    }
  })`)
  const exported = there<(bytes: Uint8Array) => { f: unknown }>(
    '(function (bytes) { return new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports })',
  )(BYTES)
  capture('vm-wasm-table.txt', {
    ...inMain(BYTES),
    "its ArrayBuffer is the test's": there('ArrayBuffer') === ArrayBuffer,
    "its WebAssembly is the test's": there('WebAssembly') === WebAssembly,
    "its Function is the test's": there('Function') === Function,
    'a buffer made there is an ArrayBuffer': there('new ArrayBuffer(1)') instanceof ArrayBuffer,
    'an exported function made there is a Function': exported.f instanceof Function,
  })
})
