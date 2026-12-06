import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// The builtin as `require('vm')`.
// biome-ignore lint/style/useNodejsImportProtocol: the bare specifier is what this file takes the builtin by
const vm = require('vm') as typeof import('node:vm')

// What the test sees of the outer context that `vm`'s this-context calls run in. Each title holds
// what the call gave.
const typeOfIt = vm.runInThisContext('typeof it')
const typeOfExpect = vm.runInThisContext('typeof expect')
const typeOfProcess = vm.runInThisContext('typeof process')
const typeOfBuffer = vm.runInThisContext('typeof Buffer')
const typeOfSetTimeout = vm.runInThisContext('typeof setTimeout')
const typeOfRequire = vm.runInThisContext('typeof require')
const sameArray = vm.runInThisContext('Array') === Array
const sameProcess = vm.runInThisContext('process') === process
const sameGlobal = vm.runInThisContext('globalThis') === globalThis
const globalIsItsGlobal = vm.runInThisContext('global === globalThis')
const script = new vm.Script('typeof it')
const scriptResult = script.runInThisContext()
const scriptIsScript = script instanceof vm.Script
const typeOfCrypto = vm.runInThisContext('typeof crypto')
const sameConsole = vm.runInThisContext('console') === console
const hasDefault = Object.keys(vm).includes('default')
const compiled = vm.compileFunction('return [typeof it, globalThis]')() as [string, unknown]
const inParsingContext = vm.compileFunction('return typeof marker', [], {
  parsingContext: vm.createContext({ marker: 1 }),
})()

test(`typeof it there is ${typeOfIt}, typeof expect ${typeOfExpect}`, () => {})
test(`typeof process there is ${typeOfProcess}, Buffer ${typeOfBuffer}, setTimeout ${typeOfSetTimeout}, require ${typeOfRequire}`, () => {})
test(`its Array is the test's: ${sameArray}, its process: ${sameProcess}, its globalThis: ${sameGlobal}`, () => {})
test(`global there is its own globalThis: ${globalIsItsGlobal}`, () => {})
test(`a vm.Script runs there: ${scriptResult}, and is a vm.Script: ${scriptIsScript}`, () => {})
test(`crypto there is ${typeOfCrypto}, its console is the test's: ${sameConsole}, vm has a default key: ${hasDefault}`, () => {})
test(`compileFunction compiles there: ${compiled[0]}, globalThis is the test's: ${compiled[1] === globalThis}; with a parsingContext: ${inParsingContext}`, () => {})

test("Object.assign onto global there leaves the test's it alone", () => {
  const wrapped = (name: string, fn: () => void) => it(name, fn)
  vm.runInThisContext('(function (g) { Object.assign(global, g) })')({ it: wrapped })
  try {
    expect(it).not.toBe(wrapped)
    expect(vm.runInThisContext('it')).toBe(wrapped)
  } finally {
    // The other file reads `typeof it` there in its title, whichever runs first.
    vm.runInThisContext('delete globalThis.it')
  }
})

// The outer context lives as long as the worker: a value an earlier file wrote there is still there.
// The marker on disk says whether the other file ran first, so the check holds in either order.
test('a value an earlier file on the worker wrote there is still there', () => {
  const marker = join(__dirname, '.harness-out', 'outer-context-ran')
  const earlier = existsSync(marker)
  const before = vm.runInThisContext('globalThis.writes ??= 0') as number
  vm.runInThisContext('globalThis.writes += 1')
  writeFileSync(marker, '')
  expect(before).toBe(earlier ? 1 : 0)
})
