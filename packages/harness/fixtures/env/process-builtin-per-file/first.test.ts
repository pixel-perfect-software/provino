// The first file on the worker (the larger, so it runs first): it sets a variable on its own
// `process` and reads it back through a module that asks for the builtin each way. The second
// file does the same with a value of its own, so a builtin kept from this file would show here.
import { identities, readings } from './helper.ts'

process.env.PROVINO_FIXTURE_VALUE = 'first'

for (const [way, value] of Object.entries(readings())) {
  test(`${way} reads: ${value}`, () => {})
}
for (const [way, same] of Object.entries(identities())) {
  test(`${way} is the global process: ${same}`, () => {})
}
