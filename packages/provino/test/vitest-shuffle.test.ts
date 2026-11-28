// B25g, T11.16: `--sequence.shuffle` and `--sequence.seed` (and the config keys) run files and tests in
// the order Vitest 5.0.5 runs them: its PRNG over each suite's children (`core.shuffle`) and the
// random file sequencer. One worker, so the file the tests append to is the run order.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'provino'
import { provinoVitest, withVitestFixture } from './vitest-recorded.ts'

const FIXTURES: readonly string[] = [
  'cli/vitest-sequence-default',
  'cli/vitest-shuffle-seed-42',
  'cli/vitest-shuffle-seed-7',
  'cli/vitest-shuffle-seed-0',
  'cli/vitest-shuffle-tests',
  'cli/vitest-shuffle-files',
  'cli/vitest-shuffle-seed-without-shuffle',
  'cli/vitest-shuffle-config',
  'cli/vitest-shuffle-config-object',
  'cli/vitest-shuffle-concurrent',
]

describe('provino vitest shuffle against Vitest 5.0.5', () => {
  for (const id of FIXTURES) {
    it(id, async () => {
      await withVitestFixture(id, async (fixture, root) => {
        const expected = fixture.golden.observed
        const ended = await provinoVitest(fixture, root)
        expect(ended.code, ended.stderr).toBe(expected?.exitCode)
        const order = await readFile(join(root, 'order.txt'), 'utf8')
        expect(order.trim().split('\n')).toEqual(expected?.files?.['order.txt']?.trim().split('\n'))
      })
    })
  }
})
