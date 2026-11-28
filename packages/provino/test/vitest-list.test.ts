// B25g, T11.16: `provino vitest list` prints what Vitest 5.0.5's `vitest list` prints, against the
// `cli/vitest-list*` goldens recorded from the real runner: the text, the JSON (to stdout and to a
// file), `--filesOnly`, the filters, the projects, and the exit code of an empty list.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'provino'
import { provinoVitestList, withVitestFixture } from './vitest-recorded.ts'

const FIXTURES: readonly string[] = [
  'cli/vitest-list',
  'cli/vitest-list-json',
  'cli/vitest-list-json-file',
  'cli/vitest-list-files-only',
  'cli/vitest-list-files-only-json',
  'cli/vitest-list-name-pattern',
  'cli/vitest-list-filter',
  'cli/vitest-list-empty',
  'cli/vitest-list-empty-name-pattern',
  'cli/vitest-list-projects',
  'cli/vitest-list-project-filter',
  'cli/vitest-list-json-projects',
  'cli/vitest-list-files-only-projects',
]

describe('provino vitest list against Vitest 5.0.5', () => {
  for (const id of FIXTURES) {
    it(id, async () => {
      await withVitestFixture(id, async (fixture, root) => {
        const expected = fixture.golden.observed
        const ended = await provinoVitestList(fixture, root)
        expect(ended.code, ended.stderr).toBe(expected?.exitCode)
        expect(ended.stdout.replaceAll(root, '<root>')).toBe(expected?.stdout)
        for (const [path, text] of Object.entries(expected?.files ?? {})) {
          const written = await readFile(join(root, path), 'utf8').catch(() => null)
          expect(written?.replaceAll(root, '<root>').trim() ?? null).toBe(text)
        }
      })
    })
  }
})
