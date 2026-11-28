// B25g: `provide` and `inject` under `provino vitest`, held to Vitest 5.0.5's recordings: config
// `test.provide`, a global setup's `project.provide` (which wins over the config's value), `inject`
// of a key nothing provided, `injected: true` fixtures, a copy per file under the default
// isolation and one shared under `isolate: false`, a value `structuredClone` refuses, the root
// project's values under `test.projects`, and a global setup two projects list.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'provino'
import { provinoVitest, withVitestFixture } from './vitest-recorded.ts'

/** The text of a file the run wrote, or `null` for one it didn't write, as the golden holds it. */
async function written(root: string, name: string): Promise<string | null> {
  try {
    return await readFile(join(root, name), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

describe('provino vitest provide and inject against Vitest 5.0.5', () => {
  for (const id of [
    'cli/vitest-provide-inject',
    'cli/vitest-provide-inject-shared-worker',
    'cli/vitest-provide-inject-unserializable',
    'cli/vitest-provide-inject-projects',
    'cli/vitest-global-setup-shared-path',
  ]) {
    it(id, () =>
      withVitestFixture(id, async (fixture, root) => {
        const expected = fixture.golden.observed
        const ended = await provinoVitest(fixture, root)
        assert.equal(ended.code, expected?.exitCode, ended.stderr + ended.stdout)
        for (const [name, text] of Object.entries(expected?.files ?? {})) {
          assert.equal(await written(root, name), text, name)
        }
      }),
    )
  }
})
