// B25g, T11.16: `provino vitest` with Vitest 5.0.5's junit reporter writes the document real Vitest
// wrote, held to the `cli/vitest-junit*` goldens: every element and attribute, the escaping, the
// failure text, the console output, each string option, under the recorder's normalization and
// the fixture's masks (times, timestamps).
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'provino'
import type { RecordedManifest } from './recorded.ts'
import { recordedFile, recordedStream } from './recorded-run.ts'
import { provinoVitest, type VitestFixture, withVitestFixture } from './vitest-recorded.ts'

const REPORT = '.harness-out/junit.xml'

const specOf = (fixture: VitestFixture): RecordedManifest['run'] =>
  (fixture.manifest as unknown as RecordedManifest).run

async function junitOf(fixture: VitestFixture, root: string): Promise<string> {
  return recordedFile(await readFile(join(root, REPORT), 'utf8'), specOf(fixture), [root])
}

describe('provino vitest junit against Vitest 5.0.5', () => {
  for (const id of ['cli/vitest-junit', 'cli/vitest-junit-options']) {
    it(`${id}: the config's reporters entry`, async () => {
      await withVitestFixture(id, async (fixture, root) => {
        await mkdir(join(root, '.harness-out'), { recursive: true })
        const observed = fixture.golden.observed
        const ended = await provinoVitest(fixture, root)
        expect(ended.code, ended.stderr).toBe(observed?.exitCode)
        expect(await junitOf(fixture, root)).toBe(observed?.files?.[REPORT])
        if (observed?.stdout !== undefined) {
          expect(recordedStream(ended.stdout, specOf(fixture), [root])).toBe(observed.stdout)
        }
      })
    })
  }

  it('cli/vitest-junit: --reporter=junit --outputFile.junit=<file> from the command line', async () => {
    await withVitestFixture('cli/vitest-junit', async (fixture, root) => {
      // The command line's reporters replace the config's, so its hostname option goes too.
      await writeFile(
        join(root, 'vitest.config.ts'),
        `export default ${JSON.stringify({ root, test: { globals: true, include: ['**/*.test.ts'] } })}\n`,
      )
      const ended = await provinoVitest(fixture, root, [
        '--reporter=junit',
        `--outputFile.junit=${REPORT}`,
      ])
      const observed = fixture.golden.observed
      expect(ended.code, ended.stderr).toBe(observed?.exitCode)
      const host = (text: string | null | undefined): string =>
        (text ?? '').replace(/hostname="[^"]*"/g, 'hostname="<host>"')
      expect(host(await junitOf(fixture, root))).toBe(host(observed?.files?.[REPORT]))
      expect(recordedStream(ended.stdout, specOf(fixture), [root])).toBe(observed?.stdout)
    })
  })
})
