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

interface SnapshotCounts {
  added: number
  matched: number
  unmatched: number
  updated: number
  clear?: unknown
}

const counts = ({ added, matched, unmatched, updated }: SnapshotCounts): string =>
  `added ${added}, matched ${matched}, unmatched ${unmatched}, updated ${updated}`

test('takes a snapshot', () => {
  expect('one').toMatchSnapshot()
})

// jest-circus 30.5 calls `clear(test)` on the matcher state's snapshot state for each test of a
// describe block it retries; a test its state took no snapshot for has nothing to take back.
test('clears a test the snapshot state has no record of (snapshot-state-clear.txt)', () => {
  const state = expect.getState().snapshotState as unknown as SnapshotCounts & {
    clear(test?: object): void
  }
  const before = counts(state)
  let cleared: unknown = 'returned'
  try {
    state.clear({ name: 'a test from another run' })
  } catch (error) {
    cleared = `${(error as Error).name}: ${(error as Error).message}`
  }
  capture('snapshot-state-clear.txt', {
    'clear is a': typeof state.clear,
    'the counts before': before,
    'clear(test)': cleared,
    'the counts after': counts(state),
  })
  expect('two').toMatchSnapshot()
})
