// A test-level bail in a native project (T5.12): `bail: { checkAfter: 'test' }` is the neutral
// policy's, so when the count is reached the queued files never start and the running ones are
// cancelled: each stops its running test, and that test and the ones left end skipped as
// `cancelled`. The totals, the json report and the exit code agree. Through the source and the
// built bin, on forks and threads. Provino's own behaviour: tests, not recordings.
import { randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'provino'
import { nativeProject, runBin } from './support.ts'

/**
 * The failing file waits until the long file is running, so the bail always lands while the long
 * one runs, whichever worker starts first. Each long test waits 60 s, awaiting, so only a cancel
 * ends it within the test's bound.
 */
function files(marker: string): Record<string, string> {
  return {
    'tests/a-fails.test.ts': [
      "import { existsSync } from 'node:fs'",
      "import { expect, test } from 'provino'",
      "test('fails once b is running', async () => {",
      '  const until = Date.now() + 30_000',
      `  while (!existsSync(${JSON.stringify(marker)})) {`,
      "    if (Date.now() > until) throw new Error('b never started')",
      '    await new Promise((resolve) => setTimeout(resolve, 10))',
      '  }',
      '  expect(1).toBe(2)',
      '})',
      "test('waits after the failure', () => new Promise((resolve) => setTimeout(resolve, 60_000)))",
      '',
    ].join('\n'),
    'tests/b-long.test.ts': [
      "import { writeFileSync } from 'node:fs'",
      "import { test } from 'provino'",
      "test('passes first', () => {})",
      "test('runs long', () => {",
      `  writeFileSync(${JSON.stringify(marker)}, 'started')`,
      '  return new Promise((resolve) => setTimeout(resolve, 60_000))',
      '})',
      "test('never starts', () => {})",
      '',
    ].join('\n'),
    'tests/c-queued.test.ts': "import { test } from 'provino'\ntest('queued', () => {})\n",
  }
}

interface Report {
  readonly files: ReadonlyArray<{
    readonly file: string
    readonly status: string
    readonly tests: ReadonlyArray<{
      readonly id: { readonly path: readonly string[] }
      readonly status: string
      readonly skipReason?: string
    }>
  }>
  readonly success: boolean
}

describe('provino run --bail in a native project', () => {
  for (const bin of ['source', 'built'] as const) {
    for (const pool of ['forks', 'threads'] as const) {
      test(`stops the running files at the count (${bin} bin, ${pool})`, async () => {
        const marker = join(tmpdir(), `provino-native-bail-${process.pid}-${randomUUID()}`)
        const dir = await nativeProject(files(marker))
        const args = [
          'run',
          '--config',
          'provino.config.mjs',
          '--pool',
          pool,
          '--maxWorkers',
          '2',
          '--bail',
          '--reporter',
          'normalized-json',
          '--outputFile',
          'results.json',
          '--reporter',
          'default',
        ]
        const started = performance.now()
        const ran = await runBin(bin, args, { cwd: dir }).finally(() => rm(marker, { force: true }))
        const elapsedMs = performance.now() - started
        expect(ran.status, `${ran.stdout}\n${ran.stderr}`).toBe(1)
        const report = JSON.parse(await readFile(join(dir, 'results.json'), 'utf8')) as Report
        const tests = Object.fromEntries(
          report.files.map((file) => [
            file.file,
            file.tests.map((one) =>
              [one.id.path.join(' > '), one.status, one.skipReason]
                .filter((part) => part !== undefined)
                .join(' '),
            ),
          ]),
        )
        expect(tests).toEqual({
          'tests/a-fails.test.ts': [
            'fails once b is running failed',
            'waits after the failure skipped cancelled',
          ],
          'tests/b-long.test.ts': [
            'passes first passed',
            'runs long skipped cancelled',
            'never starts skipped cancelled',
          ],
        })
        expect(report.files.map((file) => [file.file, file.status])).toEqual([
          ['tests/a-fails.test.ts', 'failed'],
          ['tests/b-long.test.ts', 'passed'],
        ])
        expect(report.success).toBe(false)
        // The totals count the cancelled tests as skipped; the queued file never ran.
        const output = `${ran.stdout}\n${ran.stderr}`
        expect(output).toMatch(/Tests:\s+1 failed, 3 skipped, 1 passed, 5 total/)
        expect(elapsedMs, 'the cancel ended the long tests').toBeLessThan(30_000)
      })
    }
  }
})
