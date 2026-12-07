const fs = require('node:fs')
const path = require('node:path')

const log = (line: string): void => fs.appendFileSync(path.join(__dirname, 'set.log'), `${line}\n`)
const TIMEOUT = Symbol.for('TEST_TIMEOUT_SYMBOL')
const stateSymbols = (): symbol[] =>
  Object.getOwnPropertySymbols(globalThis).filter((s) => s.description === 'JEST_STATE_SYMBOL')

// What a library that wants Jest's timeout finds: the registered symbol `jest.setTimeout` writes,
// and circus's state under its own (unregistered) symbol, found by its description.
const show = (label: string): void => {
  const [found] = stateSymbols()
  const state = found === undefined ? undefined : Reflect.get(globalThis, found)
  log(
    `${label}: symbol=${String(Reflect.get(globalThis, TIMEOUT))} states=${stateSymbols().length} ` +
      `registered=${found === undefined ? 'none' : String(Symbol.keyFor(found) !== undefined)} ` +
      `testTimeout=${state === undefined ? 'none' : String(state.testTimeout)}`,
  )
}

show('load before')
jest.setTimeout(12345)
show('load after')

test('first test', () => {
  show('first test')
  jest.setTimeout(999)
  show('first test after a call')
})

test('second test', () => {
  show('second test')
})
