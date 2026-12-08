const fs = require('node:fs')
const path = require('node:path')

const log = (line: string): void =>
  fs.appendFileSync(path.join(__dirname, 'reads.log'), `${line}\n`)

// The library's lookup: `jest.setTimeout`'s symbol, then circus's state, else undefined.
const jestTimeout = (): number | undefined => {
  const fromSymbol = Reflect.get(globalThis, Symbol.for('TEST_TIMEOUT_SYMBOL'))
  if (typeof fromSymbol === 'number') return fromSymbol
  const stateSymbol = Object.getOwnPropertySymbols(globalThis).find(
    (s) => s.description === 'JEST_STATE_SYMBOL',
  )
  const state = stateSymbol === undefined ? undefined : Reflect.get(globalThis, stateSymbol)
  return typeof state?.testTimeout === 'number' ? state.testTimeout : undefined
}

log(`load: ${jestTimeout()}`)

test('a test', () => {
  log(`test: ${jestTimeout()}`)
})
