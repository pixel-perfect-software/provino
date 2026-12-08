import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

// biome-ignore lint/style/useNodejsImportProtocol: the bare specifier is what this file takes the builtin by
const vm = require('vm') as typeof import('node:vm')

// Each title holds what a check across the test's realm and the outer context gave.
type Check = (value: unknown) => boolean
const there = <T>(code: string): T => vm.runInThisContext(code) as T

// A require failure, caught by code run in the outer context.
const requireFailure = there<(load: (id: string) => unknown) => [boolean, boolean]>(
  '(function (load) { try { load("./does-not-exist") } catch (e) { return [e instanceof Error, Object.prototype.toString.call(e) === "[object Error]"] } })',
)(require)
// What the test makes, checked there.
const isUint8Array = there<Check>('(function (v) { return v instanceof Uint8Array })')
const isArrayBuffer = there<Check>('(function (v) { return v instanceof ArrayBuffer })')
const isInt32Array = there<Check>('(function (v) { return v instanceof Int32Array })')
// What the outer context makes, checked in the test.
const madeThere = there<Uint8Array>('new Uint8Array(2)')
const bufferThere = there<() => [boolean, boolean]>(
  '(function () { const b = Buffer.from("ab"); return [b instanceof Uint8Array, b.buffer instanceof ArrayBuffer] })',
)()
const nativeErrorThere = there<() => [boolean, boolean]>(
  '(function () { try { null.x } catch (e) { return [e instanceof Error, e instanceof TypeError] } })',
)()
const errorThere = there<Error>('new Error("made there")')
const subclassThere = there<() => boolean>(
  '(function () { class Own extends Error {} return new Own() instanceof Error })',
)()

test(`a caught require failure there is an Error: ${requireFailure[0]}, tagged Error: ${requireFailure[1]}`, () => {})
test(`the test's Uint8Array there is a Uint8Array: ${isUint8Array(new Uint8Array(1))}, its Buffer: ${isUint8Array(Buffer.from('a'))}, its ArrayBuffer an ArrayBuffer: ${isArrayBuffer(new ArrayBuffer(1))}`, () => {})
test(`the test's Int32Array there is an Int32Array: ${isInt32Array(new Int32Array(1))}`, () => {})
test(`a Uint8Array made there is the test's: ${madeThere instanceof Uint8Array}, its buffer an ArrayBuffer: ${madeThere.buffer instanceof ArrayBuffer}`, () => {})
test(`a Buffer made there is a Uint8Array there: ${bufferThere[0]}, its buffer an ArrayBuffer: ${bufferThere[1]}`, () => {})
test(`its Uint8Array is the test's: ${there('Uint8Array') === Uint8Array}, ArrayBuffer: ${there('ArrayBuffer') === ArrayBuffer}, Buffer: ${there('Buffer') === Buffer}, Int32Array: ${there('Int32Array') === Int32Array}, Error: ${there('Error') === Error}`, () => {})
test(`a TypeError thrown there is an Error there: ${nativeErrorThere[0]}, a TypeError: ${nativeErrorThere[1]}; its own subclass is an Error: ${subclassThere}`, () => {})
test(`an Error made there is the test's Error: ${errorThere instanceof Error}`, () => {})

// Code run there that mixes the classes the test shares with the context's other intrinsics. The
// lines go to a file of their own, so the titles above stay held whole.
const mixed = there<() => Record<string, boolean>>(`(function () {
  return {
    'an Int32Array buffer is an ArrayBuffer': new Int32Array(2).buffer instanceof ArrayBuffer,
    'a WebAssembly memory buffer is an ArrayBuffer': new WebAssembly.Memory({ initial: 1 }).buffer instanceof ArrayBuffer,
    'a Uint8Array is an Object': new Uint8Array(1) instanceof Object,
    'Int8Array and Uint8Array share a parent': Object.getPrototypeOf(Int8Array) === Object.getPrototypeOf(Uint8Array),
  }
})`)()
writeFileSync(
  join(__dirname, 'mixed-realm.txt'),
  `${Object.entries(mixed)
    .map(([check, value]) => `${check}: ${value}`)
    .join('\n')}\n`,
)
test('code run there mixes the shared classes with its own intrinsics (mixed-realm.txt)', () => {})
