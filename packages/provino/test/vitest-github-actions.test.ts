// B25g, T11.16: `provino vitest` with Vitest 5.0.5's github-actions reporter under GITHUB_ACTIONS
// prints the annotations Vitest printed and appends its job summary to GITHUB_STEP_SUMMARY, held to
// `cli/vitest-github-actions` (the reporter named) and `cli/vitest-github-actions-default` (no
// reporter named: Vitest's default list adds it).
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'provino'
import { recordedFile, recordedStream } from './recorded-run.ts'
import { fixtureRun, prepareOut, provinoVitest, withVitestFixture } from './vitest-recorded.ts'

const SUMMARY = '.harness-out/summary.md'

describe('provino vitest github-actions against Vitest 5.0.5', () => {
  it('cli/vitest-github-actions', async () => {
    await withVitestFixture('cli/vitest-github-actions', async (fixture, root) => {
      await prepareOut(root)
      const spec = fixtureRun(fixture)
      const observed = fixture.golden.observed
      const ended = await provinoVitest(fixture, root)
      expect(ended.code, ended.stderr).toBe(observed?.exitCode)
      expect(recordedStream(ended.stdout, spec, [root])).toBe(observed?.stdout)
      const summary = recordedFile(await readFile(join(root, SUMMARY), 'utf8'), spec, [root])
      expect(summary).toBe(observed?.files?.[SUMMARY])
    })
  })

  it('cli/vitest-github-actions-default: no reporter named, GITHUB_ACTIONS adds it', async () => {
    await withVitestFixture('cli/vitest-github-actions-default', async (fixture, root) => {
      const observed = fixture.golden.observed
      const ended = await provinoVitest(fixture, root)
      expect(ended.code, ended.stderr).toBe(observed?.exitCode)
      // The annotation once: Provino's own github-actions reporter stays off beside Vitest's.
      expect(recordedStream(ended.stdout, fixtureRun(fixture), [root])).toBe(observed?.stdout)
      expect(ended.stderr).not.toMatch(/^::error/m)
    })
  })
})
