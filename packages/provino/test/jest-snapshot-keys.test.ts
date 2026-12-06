// `provino jest` builds a snapshot's key as Jest 30 does: a line break in the test's name (`\n`,
// `\r\n`, `\r`) is written escaped in the key, and a stored key is read back to the name with the
// break, so a skipped test's snapshots are not obsolete. Held to the runs Jest 30.5.2 recorded
// (`snapshot/newline-names-*`): writing a new .snap, reading it under `--ci`, `-u`, the
// "Snapshot name:" text of a mismatch, and the snapshots of skipped tests.
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, it } from 'provino'
import { assertMatchesGolden, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-snapshot-keys')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

const CASES: ReadonlyArray<readonly [id: string, shows: string]> = [
  ['snapshot/newline-names-written', 'a new .snap holds each line break in a key escaped'],
  [
    'snapshot/newline-names-existing-ci',
    'under --ci every escaped key is found and a skipped test with a break keeps its snapshots',
  ],
  [
    'snapshot/newline-names-update',
    '-u rewrites a changed value and removes an escaped key no test has',
  ],
  ['snapshot/newline-names-mismatch', 'a mismatch names the snapshot with its line breaks'],
  [
    'snapshot/newline-names-skipped',
    'a skipped test keeps a key with a break, and a backslash-n in a name reads back as a break',
  ],
]

for (const [id, shows] of CASES) {
  it(`${id}: ${shows}`, async () => {
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
  })
}
