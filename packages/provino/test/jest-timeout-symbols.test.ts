// What a library that reads Jest's timeout finds under `provino jest`, held to the runs real Jest
// 30.5.2 recorded: `jest.setTimeout` writes the registered `Symbol.for('TEST_TIMEOUT_SYMBOL')` on the
// file's global (a value of 0 included), and the global carries jest-circus's state under its own
// unregistered `Symbol('JEST_STATE_SYMBOL')`, whose `testTimeout` is the config's (5000 with none)
// until the run starts, then the symbol's value when it is truthy. A file sees nothing of another
// file's call, and a call inside a test moves the symbol and not the state.
import { describeRecorded } from './recorded-run.ts'

describeRecorded('the Jest timeout symbols, against Jest 30.5.2', 'facade/jest-timeout-symbols-', [
  [
    'facade/jest-timeout-symbols-set-timeout',
    'the symbol, the state and what a file of its own sees',
  ],
  [
    'facade/jest-timeout-symbols-config-timeout',
    "the config's testTimeout, a later call and a zero",
  ],
  [
    'facade/jest-timeout-symbols-hook-set',
    'a call from a beforeAll comes after run_start: the symbol moves, the state does not',
  ],
  ['facade/jest-timeout-symbols-library-reader', "a library's lookup: the symbol, then the state"],
])
