// B25g: `provide` and `inject` under `provino vitest`, held to Vitest 5.0.5's recordings: config
// `test.provide`, a global setup's `project.provide` (which wins over the config's value), `inject`
// of a key nothing provided, `injected: true` fixtures, two files on one worker, a value
// `structuredClone` refuses, and a child project that extends the root.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { it } from 'provino'
import { provinoVitest, withVitestFixture } from './vitest-recorded.ts'

/** The text of a file the recorded run wrote, as the golden holds it. */
async function written(root: string, name: string): Promise<string> {
  return readFile(join(root, name), 'utf8')
}

it('cli/vitest-provide-inject', () =>
  withVitestFixture('cli/vitest-provide-inject', async (fixture, root) => {
    const expected = fixture.golden.observed
    const ended = await provinoVitest(fixture, root)
    assert.equal(ended.code, expected?.exitCode, ended.stderr + ended.stdout)
    for (const name of ['a.json', 'b.json']) {
      assert.equal(await written(root, name), expected?.files?.[name], name)
    }
  }))

it('cli/vitest-provide-inject-unserializable', () =>
  withVitestFixture('cli/vitest-provide-inject-unserializable', async (fixture, root) => {
    const expected = fixture.golden.observed
    const ended = await provinoVitest(fixture, root)
    assert.equal(ended.code, expected?.exitCode, ended.stderr + ended.stdout)
    assert.equal(await written(root, 'error.json'), expected?.files?.['error.json'])
  }))

it('cli/vitest-provide-inject-projects', () =>
  withVitestFixture('cli/vitest-provide-inject-projects', async (fixture, root) => {
    const expected = fixture.golden.observed
    const ended = await provinoVitest(fixture, root)
    assert.equal(ended.code, expected?.exitCode, ended.stderr + ended.stdout)
    assert.equal(await written(root, 'runs.jsonl'), expected?.files?.['runs.jsonl'])
  }))
