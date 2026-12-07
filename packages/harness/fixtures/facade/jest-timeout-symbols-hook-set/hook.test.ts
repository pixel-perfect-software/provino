const fs = require('node:fs')
const path = require('node:path')

const log = (line: string): void => fs.appendFileSync(path.join(__dirname, 'hook.log'), `${line}\n`)
const TIMEOUT = Symbol.for('TEST_TIMEOUT_SYMBOL')

// What a library that wants Jest's timeout finds: the registered symbol `jest.setTimeout` writes,
// and circus's state under its own (unregistered) symbol, found by its description.
const show = (label: string): void => {
  const found = Object.getOwnPropertySymbols(globalThis).find(
    (s) => s.description === 'JEST_STATE_SYMBOL',
  )
  const state = found === undefined ? undefined : Reflect.get(globalThis, found)
  log(
    `${label}: symbol=${String(Reflect.get(globalThis, TIMEOUT))} ` +
      `testTimeout=${state === undefined ? 'none' : String(state.testTimeout)}`,
  )
}

show('load')

beforeAll(() => {
  show('beforeAll before the call')
  jest.setTimeout(30000)
  show('beforeAll after the call')
})

test('a test', () => {
  show('test')
})

afterAll(() => {
  show('afterAll')
})
