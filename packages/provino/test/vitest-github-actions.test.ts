// B25g, T11.16: `provino vitest --reporter=github-actions` under GITHUB_ACTIONS prints the
// annotations Vitest 5.0.5 printed and appends its job summary to GITHUB_STEP_SUMMARY, held to
// `cli/vitest-github-actions` (the annotation lines of stdout, the summary file).
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'provino'
import type { RecordedManifest } from './recorded.ts'
import { recordedFile, recordedStream } from './recorded-run.ts'
import { provinoVitest, withVitestFixture } from './vitest-recorded.ts'

const SUMMARY = '.harness-out/summary.md'

describe('provino vitest github-actions against Vitest 5.0.5', () => {
  it('cli/vitest-github-actions', async () => {
    await withVitestFixture('cli/vitest-github-actions', async (fixture, root) => {
      await mkdir(join(root, '.harness-out'), { recursive: true })
      const spec = (fixture.manifest as unknown as RecordedManifest).run
      const observed = fixture.golden.observed
      const ended = await provinoVitest(fixture, root)
      expect(ended.code, ended.stderr).toBe(observed?.exitCode)
      expect(recordedStream(ended.stdout, spec, [root])).toBe(observed?.stdout)
      const summary = recordedFile(await readFile(join(root, SUMMARY), 'utf8'), spec, [root])
      expect(summary).toBe(observed?.files?.[SUMMARY])
    })
  })
})
