// B25g, T11.16: `provino vitest <file>:<line>` runs what Vitest 5.0.5 runs (`interpretTaskModes`: a
// task whose location is on a line runs, with everything under it) and fails as Vitest fails, against
// the `cli/vitest-line-*` goldens recorded from the real runner.
import { relative } from 'node:path'
import { describe, expect, it } from 'provino'
import { reportedRun, withVitestFixture } from './vitest-recorded.ts'

const OUTPUT = '.harness-out/vitest.json'

const FIXTURES: readonly string[] = [
  'cli/vitest-line-test',
  'cli/vitest-line-describe',
  'cli/vitest-line-outer-describe',
  'cli/vitest-line-body',
  'cli/vitest-line-nomatch',
  'cli/vitest-line-two',
  'cli/vitest-line-one-matches',
  'cli/vitest-line-plus-file',
  'cli/vitest-line-plus-substring',
  'cli/vitest-line-dot-slash',
  'cli/vitest-line-subdir',
  'cli/vitest-line-range',
  'cli/vitest-line-file-not-found',
  'cli/vitest-line-substring',
  'cli/vitest-line-disabled',
  'cli/vitest-line-name-pattern',
]

interface Json {
  readonly testResults: readonly {
    readonly name: string
    readonly status: string
    readonly message?: string
    readonly assertionResults: readonly {
      readonly ancestorTitles: readonly string[]
      readonly title: string
      readonly status: string
    }[]
  }[]
}

describe('provino vitest file:line against Vitest 5.0.5', () => {
  for (const id of FIXTURES) {
    it(id, async () => {
      await withVitestFixture(id, async (fixture, root) => {
        const text = await reportedRun(fixture, root, OUTPUT)
        const files = (fixture.golden.files ?? []).map((file) => ({
          file: file.file,
          status: file.status,
          message: file.fileError?.message,
          tests: (file.tests ?? []).map((test) => [test.id.path.join(' > '), test.status]),
        }))
        if (text === null) {
          expect(files).toEqual([])
          return
        }
        const json = JSON.parse(text) as Json
        const actual = json.testResults
          .map((file) => ({
            file: relative(root, file.name),
            status: file.status,
            message: file.message === '' ? undefined : file.message,
            tests: file.assertionResults.map((test) => [
              [...test.ancestorTitles, test.title].join(' > '),
              test.status,
            ]),
          }))
          .sort((a, b) => a.file.localeCompare(b.file))
        expect(actual).toEqual(files)
      })
    })
  }
})
