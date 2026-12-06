// `provino jest` serves `@jest/globals`, `expect` and `@jest/expect` but not `jest-mock`: a
// test file's require or import of it loads the project's own package, and with none installed it
// fails with the module-not-found error, as in Jest 30.5.2 (`module/own-jest-mock`,
// `module/no-jest-mock`).
import assert from 'node:assert/strict'
import { describe, it } from 'provino'
import { provinoRun, sorted } from './live-jest.ts'
import { loadFixture, materialize } from './recorded.ts'

/** Runs the fixture through the bin and holds each test's status to the one Jest recorded. */
async function holdsJestStatuses(id: string): Promise<void> {
  const fixture = await loadFixture(id)
  const project = await materialize(fixture)
  try {
    const recorded = new Map<string, string>()
    for (const file of fixture.golden.files) {
      for (const test of file.tests ?? []) {
        recorded.set(`${file.file}::${test.id.path.join(' ')}`, test.status)
      }
    }
    assert.ok(recorded.size > 0)
    const ended = await provinoRun(project.root)
    assert.deepEqual(sorted(ended.statuses), sorted(recorded), ended.stderr)
  } finally {
    await project.dispose()
  }
}

describe('jest-mock is not served, against Jest 30.5.2', () => {
  it("module/own-jest-mock: a require and an import get the project's package", () =>
    holdsJestStatuses('module/own-jest-mock'))

  it("module/no-jest-mock: with none installed a require throws Jest's not-found error", () =>
    holdsJestStatuses('module/no-jest-mock'))
})
