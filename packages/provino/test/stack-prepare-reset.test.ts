// A stack read while code has cleared `Error.prepareStackTrace` for a moment, as a UI library's
// development build does around its component-stack read. Real Jest 30.5.2 maps those frames to the
// file as written (`env/realm-stack-prepare-reset`: the test's context has no formatter then, and
// Node formats with the one the runner installed in its own context). At the realm tier the file's
// context has no formatter of its own either and Node falls back to the worker's, which keeps its
// mapping when code clears the property: each test of the fixture has the status Jest gave it.
import assert from 'node:assert/strict'
import { describe, it } from 'provino'
import { provinoRun, sorted } from './live-jest.ts'
import { loadFixture, materialize } from './recorded.ts'

const ID = 'env/realm-stack-prepare-reset'

describe('stacks read while Error.prepareStackTrace is cleared, against Jest 30.5.2', () => {
  it(`${ID}: each test has Jest's status`, async () => {
    const fixture = await loadFixture(ID)
    const project = await materialize(fixture)
    try {
      const recorded = new Map<string, string>()
      for (const file of fixture.golden.files) {
        for (const test of file.tests ?? []) {
          recorded.set(`${file.file}::${test.id.path.join(' ')}`, test.status)
        }
      }
      assert.equal(recorded.size, 6)
      const ended = await provinoRun(project.root)
      assert.deepEqual(sorted(ended.statuses), sorted(recorded), ended.stderr)
    } finally {
      await project.dispose()
    }
  })
})
