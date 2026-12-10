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

// A capture file holds one line per check, in the order given.
const capture = (name: string, checks: Record<string, boolean>): void => {
  writeFileSync(
    join(__dirname, name),
    `${Object.entries(checks)
      .map(([check, value]) => `${check}: ${value}`)
      .join('\n')}\n`,
  )
}

// Code run there that mixes the classes the test shares with the context's other intrinsics. The
// lines go to a file of their own, so the titles above stay held whole.
const mixed = there<() => Record<string, boolean>>(`(function () {
  return {
    'an Int32Array buffer is an ArrayBuffer': new Int32Array(2).buffer instanceof ArrayBuffer,
    'a Uint8Array is an Object': new Uint8Array(1) instanceof Object,
    'Int8Array and Uint8Array share a parent': Object.getPrototypeOf(Int8Array) === Object.getPrototypeOf(Uint8Array),
  }
})`)()
// A WebAssembly memory made there, by the constructor and by an instantiated module that exports
// one (a hand-written binary: a module with one exported memory of one page, `mem`). Code run there
// instantiates it, so the memory is made there too.
const wasmBytes = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x05, 0x03, 0x01, 0x00, 0x01, 0x07, 0x07, 0x01,
  0x03, 0x6d, 0x65, 0x6d, 0x02, 0x00,
])
const memories = there<(bytes: Uint8Array) => Record<string, boolean>>(`(function (bytes) {
  const made = new WebAssembly.Memory({ initial: 1 })
  const exported = new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports.mem
  return {
    'a constructed memory is a WebAssembly.Memory': made instanceof WebAssembly.Memory,
    'a constructed memory buffer is an ArrayBuffer': made.buffer instanceof ArrayBuffer,
    'an exported memory is a WebAssembly.Memory': exported instanceof WebAssembly.Memory,
    'an exported memory buffer is an ArrayBuffer': exported.buffer instanceof ArrayBuffer,
  }
})`)(wasmBytes)
capture('webassembly.txt', memories)

// What WebAssembly's own results are there: the engine's own `Promise`, `Object` and `Array` in
// Jest's main context, which is one realm with the `WebAssembly` the code run there reads.
const results = there<
  (bytes: Uint8Array) => Promise<Record<string, boolean>>
>(`(async function (bytes) {
  const promise = WebAssembly.instantiate(bytes)
  const isPromise = promise instanceof Promise
  const result = await promise
  const module = new WebAssembly.Module(bytes)
  return {
    'WebAssembly.instantiate(bytes) is a Promise': isPromise,
    'its result is an Object': result instanceof Object,
    'its instance is an Object': result.instance instanceof Object,
    'Module.exports(module) is an Array': WebAssembly.Module.exports(module) instanceof Array,
    'Module.customSections(module, "x") is an Array': WebAssembly.Module.customSections(module, 'x') instanceof Array,
  }
})`)

test('code run there makes WebAssembly memories (webassembly.txt)', () => {})

test('code run there mixes the shared classes with its own intrinsics (mixed-realm.txt)', async () => {
  capture('mixed-realm.txt', {
    ...mixed,
    ...(await results(wasmBytes)),
    // From the test file: the `WebAssembly` code run there reads is not the test's.
    "its WebAssembly is the test's": there('WebAssembly') === WebAssembly,
  })
})
