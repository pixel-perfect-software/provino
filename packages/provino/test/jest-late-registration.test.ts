// Tests and hooks a project's helper adds from inside a running test, through jest-circus's state
// object that its environment keeps on the test's global (`env/handle-test-event-late-registration`):
// the helper points the state at a describe block it kept at collection, clears the running test
// and the started flag, and registers. Real Jest 30.5.2 adds them to that block, so they run when
// the block does, after the running test. `provino jest` must run the same tests in the same order,
// with the same statuses and locations, and the helper must read the new entries from the block.
// Beside it, `env/handle-test-event-global-keys`: keys an environment's `handleTestEvent` changes on
// its own global are the test's in Jest, where the two globals are one, so each test reads the value
// its own events set, a key the handler deleted is gone, and a test's assignment is the handler's.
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

const LATE = 'env/handle-test-event-late-registration'
const KEYS = 'env/handle-test-event-global-keys'

interface JestJson {
  readonly testResults: ReadonlyArray<{
    readonly assertionResults: ReadonlyArray<{
      readonly ancestorTitles: readonly string[]
      readonly title: string
      readonly status: string
      readonly location?: { readonly line: number; readonly column: number } | null
    }>
  }>
}

/** Runs a recorded fixture through `provino jest` and holds its log file and results to Jest's. */
async function holdToJest(id: string, log: string): Promise<void> {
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
      ],
      { cwd: project.root },
    )
    const recorded = fixture.golden.observed?.files?.[log]
    assert.equal(typeof recorded, 'string', `the recording has ${log}`)
    const written = await readFile(join(project.root, log), 'utf8').catch(() => '')
    assert.equal(written, recorded, ended.stderr.slice(-2000))
    const report = JSON.parse(await readFile(out, 'utf8')) as JestJson
    const got = report.testResults.flatMap((file) =>
      file.assertionResults.map((test) => ({
        path: [...test.ancestorTitles, test.title].join(' > '),
        status: test.status,
        location: test.location ?? null,
      })),
    )
    const want = fixture.golden.files.flatMap((file) =>
      (file.tests ?? []).map((test) => ({
        path: test.id.path.join(' > '),
        status: test.status,
        location: test.location ?? null,
      })),
    )
    assert.deepEqual(got, want)
    assert.equal(ended.code, fixture.golden.observed?.exitCode, ended.stderr)
  } finally {
    await project.dispose()
  }
}

describe('tests registered into an unstarted block while another test runs, against Jest 30.5.2', () => {
  it(`${LATE}: the same tests run in the same order with the same results`, () =>
    holdToJest(LATE, 'late.log'))
})

describe("keys an environment's handleTestEvent changes on its global, against Jest 30.5.2", () => {
  it(`${KEYS}: each test reads the values its events set, and a deleted key is gone`, () =>
    holdToJest(KEYS, 'keys.log'))
})
