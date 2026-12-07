// Tests a project's helper registers, while a test runs, into a describe block that is running
// (`env/handle-test-event-join-running-block`, `env/handle-test-event-join-name-filter`): a custom
// environment keeps jest-circus's state from `handleTestEvent`, and a test points the state at a
// block captured at collection, clears the running test and the started flag, and registers, as a
// bundler's test helper does when a test loads a chunk that declares tests. Real Jest 30.5.2 pushes
// the new tests onto the running block's live children, so they run after the block's remaining
// children, with the block's each-hooks; the block's `*All` hooks were read when it started. Each
// file's log is what ran, in order. Two files differ by design: Jest never runs a test registered
// into a block that has finished, or a concurrent test registered after its block's concurrent
// group ran, and then fails the whole file ("Status should be present after tests are run.").
import assert from 'node:assert/strict'
import { mkdir, readFile, symlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'provino'
import { loadFixture, materialize } from './recorded.ts'
import { spawnCli } from './support.ts'

const require = createRequire(
  fileURLToPath(new URL('../../dialect-jest/package.json', import.meta.url)),
)

const RUNNING = 'env/handle-test-event-join-running-block'
const FILTER = 'env/handle-test-event-join-name-filter'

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

interface Outcome {
  readonly code: number | null
  readonly stderr: string
  readonly logs: ReadonlyMap<string, string>
  readonly rows: ReadonlyMap<string, readonly Row[]>
  readonly failures: ReadonlyMap<string, string>
}

/** Runs a recorded fixture through `provino jest` and reads each test file's log and results. */
async function runFixture(id: string, argv: readonly string[]): Promise<Outcome> {
  const fixture = await loadFixture(id)
  const project = await materialize(fixture)
  try {
    const target = dirname(require.resolve('jest-environment-node/package.json'))
    await mkdir(join(project.root, 'node_modules'), { recursive: true })
    await symlink(target, join(project.root, 'node_modules', 'jest-environment-node'))
    const out = join(project.root, '.out-provino.json')
    const ended = await spawnCli(
      [
        'jest',
        `--config=${join(project.root, 'jest.config.json')}`,
        '--ci',
        '--testLocationInResults',
        '--json',
        `--outputFile=${out}`,
        ...argv,
      ],
      { cwd: project.root },
    )
    const logs = new Map<string, string>()
    for (const name of Object.keys(fixture.golden.observed?.files ?? {})) {
      logs.set(name, await readFile(join(project.root, name), 'utf8').catch(() => ''))
    }
    const report = JSON.parse(await readFile(out, 'utf8')) as JestJson
    const rows = new Map<string, readonly Row[]>()
    const failures = new Map<string, string>()
    for (const file of report.testResults) {
      const name = file.name.slice(project.root.length + 1)
      rows.set(
        name,
        file.assertionResults.map((test) => ({
          path: [...test.ancestorTitles, test.title].join(' > '),
          status: test.status,
          location: test.location ?? null,
        })),
      )
      for (const test of file.assertionResults) {
        const path = [...test.ancestorTitles, test.title].join(' > ')
        failures.set(`${name} > ${path}`, test.failureMessages.join('\n'))
      }
    }
    return { code: ended.code, stderr: ended.stderr, logs, rows, failures }
  } finally {
    await project.dispose()
  }
}

/** A golden's test status as Jest's `--json` names it (the golden's `skipped` is Jest's `pending`). */
const JSON_STATUS: Readonly<Record<string, string>> = { skipped: 'pending' }

/** The golden's tests of one file, as `runFixture` reads Provino's. */
async function recordedRows(id: string, name: string): Promise<readonly Row[]> {
  const fixture = await loadFixture(id)
  const file = fixture.golden.files.find((entry) => entry.file === name)
  return (file?.tests ?? []).map((test) => ({
    path: test.id.path.join(' > '),
    status: JSON_STATUS[test.status] ?? test.status,
    location: test.location ?? null,
  }))
}

async function recordedLog(id: string, name: string): Promise<string> {
  const recorded = (await loadFixture(id)).golden.observed?.files?.[name]
  assert.equal(typeof recorded, 'string', `the recording has ${name}`)
  return recorded as string
}

let running: Promise<Outcome> | undefined
const runningBlock = (): Promise<Outcome> => {
  running ??= runFixture(RUNNING, [])
  return running
}

describe('tests registered into a running block while a test runs, against Jest 30.5.2', () => {
  for (const name of [
    'running-block.test.ts',
    'concurrent.test.ts',
    'retry.test.ts',
    'only.test.ts',
  ]) {
    it(`${RUNNING}: ${name} runs the same tests in the same order with the same results`, async () => {
      const outcome = await runningBlock()
      const log = name.replace(/\.test\.ts$/, '.log')
      assert.equal(
        outcome.logs.get(log),
        await recordedLog(RUNNING, log),
        outcome.stderr.slice(-2000),
      )
      assert.deepEqual(outcome.rows.get(name), await recordedRows(RUNNING, name))
    })
  }

  it(`${RUNNING}: the run exits as Jest's did`, async () => {
    const outcome = await runningBlock()
    const fixture = await loadFixture(RUNNING)
    assert.equal(outcome.code, fixture.golden.observed?.exitCode, outcome.stderr.slice(-2000))
  })

  // Declared difference: Jest adds the test to the finished block, never runs it, and fails the
  // file with no results; Provino refuses the registration, so the registering test fails and the
  // rest of the file reports as it ran. The same tests run either way.
  it(`${RUNNING}: a test registered into a finished block is refused, and nothing else changes`, async () => {
    const outcome = await runningBlock()
    const name = 'finished-block.test.ts'
    const log = 'finished-block.log'
    assert.equal(outcome.logs.get(log), await recordedLog(RUNNING, log))
    assert.deepEqual(await recordedRows(RUNNING, name), [])
    assert.deepEqual(
      outcome.rows.get(name)?.map((row) => `${row.path}: ${row.status}`),
      [
        'first > ran: passed',
        'second > registers into the finished block: failed',
        'second > after: passed',
      ],
    )
    assert.match(
      outcome.failures.get(`${name} > second > registers into the finished block`) ?? '',
      /cannot be called inside a running test/,
    )
  })

  // Declared difference: Jest regroups a block's concurrent tests once, so a concurrent test that
  // joins after the group ran is never run and the file fails with no results; Provino runs it
  // on its own after the block's other children.
  it(`${RUNNING}: a concurrent test that joins after the concurrent group ran runs on its own`, async () => {
    const outcome = await runningBlock()
    assert.equal(
      outcome.logs.get('concurrent-lost.log'),
      `${await recordedLog(RUNNING, 'concurrent-lost.log')}test group > joined concurrent\n`,
    )
    assert.deepEqual(
      outcome.rows.get('concurrent-lost.test.ts')?.map((row) => `${row.path}: ${row.status}`),
      [
        'group > first concurrent: passed',
        'group > registers a concurrent test: passed',
        'group > joined concurrent: passed',
      ],
    )
  })
})

describe('the name filter decides each test that joins a running block, against Jest 30.5.2', () => {
  it(`${FILTER}: the same tests run with the same results under -t`, async () => {
    const outcome = await runFixture(FILTER, ['-t', 'keep'])
    assert.equal(
      outcome.logs.get('name-filter.log'),
      await recordedLog(FILTER, 'name-filter.log'),
      outcome.stderr.slice(-2000),
    )
    assert.deepEqual(
      outcome.rows.get('name-filter.test.ts'),
      await recordedRows(FILTER, 'name-filter.test.ts'),
    )
    const fixture = await loadFixture(FILTER)
    assert.equal(outcome.code, fixture.golden.observed?.exitCode, outcome.stderr.slice(-2000))
  })
})
