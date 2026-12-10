// `provino jest` prints a failed `toMatchSnapshot` as Jest 30 does: the diff of a multi-line
// string or an object carries the change counts in its header (`- Snapshot  - 1`), a multi-line
// string is diffed as lines and not as its quoted form, and a one-line string is two labelled lines.
// Held to the run Jest 30.5.2 recorded (`snapshot/mismatch-diff-counts`).
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, it } from 'provino'
import { assertMatchesGolden, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-snapshot-diff')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

it('snapshot/mismatch-diff-counts: a failed snapshot reads as Jest prints it, change counts included', async () => {
  assertMatchesGolden(
    'snapshot/mismatch-diff-counts',
    await provinoOn('snapshot/mismatch-diff-counts', { parent: PARENT }),
  )
})
