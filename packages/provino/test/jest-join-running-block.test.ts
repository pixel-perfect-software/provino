// Tests a project's helper registers, while a test runs, into a describe block that is running
// (`env/handle-test-event-join-running-block`, `-name-filter`, `-randomize`): a custom environment
// keeps jest-circus's state from `handleTestEvent`, and a test points the state at a block captured
// at collection, clears the running test and the started flag, and registers, as a bundler's test
// helper does when a test loads a chunk that declares tests. Real Jest 30.5.2 pushes the new tests
// onto the running block's live children, so they run after the block's remaining children; a
// test takes its block's each-hooks as it starts; the block's `*All` hooks were read when it
// started; a joined `.only` skips what is still to run, a waiting retry included; under
// `--randomize` the joined test is reported after the shuffled ones. Each file's log is what ran,
// in order. Two files differ by design: Jest never runs a test registered into a block that has
// finished, or a concurrent test registered after its block's concurrent group ran, and then fails
// the whole file ("Status should be present after tests are run.").
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, it } from 'provino'
import {
  assertMatchesGolden,
  linkEnvironments,
  provinoOn,
  RESULTS,
  type RecordedRun,
  WORK,
} from './recorded-run.ts'

const RUNNING = 'env/handle-test-event-join-running-block'
const FILTER = 'env/handle-test-event-join-name-filter'
const RANDOMIZE = 'env/handle-test-event-join-randomize'

/** The files where Provino differs from Jest on purpose (see the header). */
const BY_DESIGN = new Set(['finished-block.test.ts', 'concurrent-lost.test.ts'])

interface JestJson {
  readonly testResults: ReadonlyArray<{
    readonly name: string
    readonly assertionResults: ReadonlyArray<{
      readonly ancestorTitles: readonly string[]
      readonly title: string
      readonly status: string
      readonly failureMessages: readonly string[]
      readonly location?: { readonly line: number; readonly column: number } | null
    }>
  }>
}

interface Row {
  readonly path: string
  readonly status: string
  readonly location: { readonly line: number; readonly column: number } | null
}

/** A golden's test status as Jest's `--json` names it (the golden's `skipped` is Jest's `pending`). */
const JSON_STATUS: Readonly<Record<string, string>> = { skipped: 'pending' }

/** Each file's tests in Provino's results, keyed by the file's path from the project's root. */
function provinoRows(run: RecordedRun): Map<string, readonly (Row & { failure: string })[]> {
  const report = run.rawJson(RESULTS) as unknown as JestJson | null
  assert.ok(report !== null, 'the run wrote its results')
  const rows = new Map<string, readonly (Row & { failure: string })[]>()
  for (const file of report.testResults) {
    rows.set(
      file.name.slice(file.name.lastIndexOf('/') + 1),
      file.assertionResults.map((test) => ({
        path: [...test.ancestorTitles, test.title].join(' > '),
        status: test.status,
        location: test.location ?? null,
        failure: test.failureMessages.join('\n'),
      })),
    )
  }
  return rows
}

/** The golden's tests of one file, as `provinoRows` reads Provino's. */
function recordedRows(run: RecordedRun, name: string): readonly Row[] {
  const file = run.fixture.golden.files.find((entry) => entry.file === name)
  return (file?.tests ?? []).map((test) => ({
    path: test.id.path.join(' > '),
    status: JSON_STATUS[test.status] ?? test.status,
    location: test.location ?? null,
  }))
}

/** Every file's tests equal Jest's, but the files Provino differs on by design. */
function assertRows(run: RecordedRun): void {
  const rows = provinoRows(run)
  for (const file of run.fixture.golden.files) {
    if (BY_DESIGN.has(file.file)) continue
    assert.deepEqual(
      rows.get(file.file)?.map(({ failure: _, ...row }) => row),
      recordedRows(run, file.file),
      file.file,
    )
  }
}

const PARENT = join(WORK, 'jest-join-running-block')

/** A fixture through `provino jest` on forked workers (its own argv) and in band (`-i` added). */
async function bothWays(id: string, check: (run: RecordedRun, how: string) => void): Promise<void> {
  await linkEnvironments(PARENT)
  const fixture = await provinoOn(id, { parent: PARENT })
  check(fixture, 'forked')
  const argv = [...(fixture.fixture.manifest.run?.argv?.jest ?? []), '-i']
  check(await provinoOn(id, { parent: PARENT, argv }), 'in band')
}

describe('tests registered into a running block while a test runs, against Jest 30.5.2', () => {
  it(`${RUNNING}: every file runs the same tests in the same order with the same results`, () =>
    bothWays(RUNNING, (run) => {
      assertMatchesGolden(RUNNING, run, {
        declared: {
          'file:concurrent-lost.log': {
            golden: 'test group > first concurrent\ntest group > registers a concurrent test\n',
            provino:
              'test group > first concurrent\ntest group > registers a concurrent test\ntest group > joined concurrent\n',
            reason:
              "Jest regroups a block's concurrent tests once, so a concurrent test that joins after the group ran never runs and the file fails; Provino runs it on its own after the block's other children",
          },
        },
      })
      assertRows(run)
      const rows = provinoRows(run)
      // Declared difference: Jest adds the test to the finished block, never runs it, and fails
      // the file with no results; Provino refuses the registration, so the registering test fails
      // and the rest of the file reports as it ran. The same tests run either way (the log above).
      assert.deepEqual(recordedRows(run, 'finished-block.test.ts'), [])
      const finished = rows.get('finished-block.test.ts') ?? []
      assert.deepEqual(
        finished.map((row) => `${row.path}: ${row.status}`),
        [
          'first > ran: passed',
          'second > registers into the finished block: failed',
          'second > after: passed',
        ],
      )
      assert.match(finished[1]?.failure ?? '', /cannot be called inside a running test/)
      // Declared difference (the log above): Provino runs the late concurrent test.
      assert.deepEqual(recordedRows(run, 'concurrent-lost.test.ts'), [])
      assert.deepEqual(
        rows.get('concurrent-lost.test.ts')?.map((row) => `${row.path}: ${row.status}`),
        [
          'group > first concurrent: passed',
          'group > registers a concurrent test: passed',
          'group > joined concurrent: passed',
        ],
      )
    }))
})

describe('the name filter and the shuffle reach a test that joins a running block, against Jest 30.5.2', () => {
  for (const id of [FILTER, RANDOMIZE]) {
    it(`${id}: the same tests run in the same order with the same results`, () =>
      bothWays(id, (run) => {
        assertMatchesGolden(id, run)
        assertRows(run)
      }))
  }
})
