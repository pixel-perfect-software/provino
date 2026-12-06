// The second file on the worker: its own value, read back through the same module.
import { identities, readings } from './helper.ts'

process.env.PROVINO_FIXTURE_VALUE = 'second'

for (const [way, value] of Object.entries(readings())) {
  test(`${way} reads: ${value}`, () => {})
}
for (const [way, same] of Object.entries(identities())) {
  test(`${way} is the global process: ${same}`, () => {})
}
