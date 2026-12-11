/** @provino-isolate realm */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

// One line per check, in the order given, in a file next to this one.
const capture = (name: string, checks: Record<string, unknown>): void => {
  writeFileSync(
    join(__dirname, name),
    `${Object.entries(checks)
      .map(([check, value]) => `${check}: ${String(value)}`)
      .join('\n')}\n`,
  )
}

interface SnapshotState {
  added: number
  matched: number
  unmatched: number
  updated: number
  _counters: Map<string, number>
  clear(test?: object): void
}

const counts = ({ added, matched, unmatched, updated }: SnapshotState): string =>
  `added ${added}, matched ${matched}, unmatched ${unmatched}, updated ${updated}`

// What a test runner that runs jest-circus inside a test does: the inner circus names its own test
// as the matcher state's `currentTestIdentity` (jest-circus 30.5 index.js), jest-snapshot records
// a snapshot against that test, and when the inner describe is retried circus calls `clear(test)`
// for it, which takes back the snapshot's count, its key's number and what it wrote.
const takeAndClear = (file: string): void => {
  const inner = { name: 'an inner test' }
  const state = expect.getState().snapshotState as unknown as SnapshotState
  const name = expect.getState().currentTestName ?? ''
  ;(expect.setState as (state: object) => void)({ currentTestIdentity: () => inner })
  expect('inner').toMatchSnapshot()
  const afterFirst = `${counts(state)}, counter ${state._counters.get(name)}`
  state.clear(inner)
  const afterClear = `${counts(state)}, counter ${state._counters.get(name)}`
  expect('inner').toMatchSnapshot()
  capture(file, {
    'after the first snapshot': afterFirst,
    'after clear(test)': afterClear,
    'after the second snapshot': `${counts(state)}, counter ${state._counters.get(name)}`,
  })
}

test('takes a snapshot as an inner test, clears it, takes it again (snapshot-state-clear-identity.txt)', () => {
  takeAndClear('snapshot-state-clear-identity.txt')
})

test('a later test numbers its own snapshots', () => {
  expect('later').toMatchSnapshot()
})
