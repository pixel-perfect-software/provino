// A Jest config that names `runner: 'jest-light-runner'` (or its `/child-process` entry), through
// `provino jest`, held to the runs the real light runner recorded on Jest 30.5.2: it imports each
// test file with Node's own `import()`, so Node's resolution, conditions, interop and module format
// apply (`cli/light-runner-modules`, whose titles say what each import gave, and `fn.toString()`
// titles keep the file's own text), and it sets no deadline on a test or a hook
// (`cli/light-runner-no-timeout`), nor from a test's or a hook's own timeout argument, and its `jest`
// object has no `setTimeout` (`cli/light-runner-explicit-timeout`). It imports each setup file once
// per worker, calls a function default export, and drops the hooks one registers
// (`cli/light-runner-setup-files`); a setup that throws fails its file and the next file runs every
// setup file again (`cli/light-runner-setup-throws`); a serializer the setup adds applies to every
// file, one a test file adds to that file alone (`cli/light-runner-setup-serializer`).
import { strict as assert } from 'node:assert'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, describe, it } from 'provino'
import { assertMatchesGolden, provinoOn, type RecordedRun, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-light-runner')
const RESULTS = 'json:.harness-out/jest.json'

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

interface TestView {
  readonly file: string
  readonly title: string
  readonly status: string
}

/** Each test's file, title and status in a results file, in the file's order. */
function testsOf(results: unknown): readonly TestView[] {
  const files = Reflect.get(Object(results), 'testResults')
  assert.ok(Array.isArray(files), 'the results file has no testResults')
  return files.flatMap((entry: unknown) => {
    const tests = Reflect.get(Object(entry), 'assertionResults')
    assert.ok(Array.isArray(tests), 'a file result has no assertionResults')
    return tests.map((test: unknown) => ({
      file: String(Reflect.get(Object(entry), 'name')),
      title: String(Reflect.get(Object(test), 'title')),
      status: String(Reflect.get(Object(test), 'status')),
    }))
  })
}

/** What the light runner writes and `provino jest` doesn't: each test's own counts. */
const RUNNER_OWN = (results: unknown): unknown =>
  testsOf(results).length === 0
    ? []
    : (Reflect.get(Object(results), 'testResults') as readonly unknown[]).flatMap((entry) =>
        (Reflect.get(Object(entry), 'assertionResults') as readonly unknown[]).map((test) => ({
          numPassingAsserts: Reflect.get(Object(test), 'numPassingAsserts'),
          fullName: Reflect.get(Object(test), 'fullName'),
        })),
      )

/**
 * Holds the run to the golden: the exit code, the kept stderr lines and every test's title and
 * status. The results file differs only where the light runner reports its own counts
 * (`numPassingAsserts` is 0 for every test it ran; Provino counts the assertions).
 */
function assertLightRunnerRun(id: string, run: RecordedRun, provinoCounts: unknown): void {
  const golden = run.fixture.golden.observed?.json?.['.harness-out/jest.json']
  assert.deepEqual(testsOf(run.json['.harness-out/jest.json']), testsOf(golden), `${id}: tests`)
  assertMatchesGolden(id, run, {
    declared: {
      [RESULTS]: {
        view: RUNNER_OWN,
        golden: testsOf(golden).map(({ title }) => ({ numPassingAsserts: 0, fullName: title })),
        provino: provinoCounts,
        reason:
          'the light runner reports numPassingAsserts 0 for a passing test; Provino counts the assertions',
      },
    },
  })
}

describe('a Jest config with runner: jest-light-runner, against the light runner on Jest 30.5.2', () => {
  it("cli/light-runner-modules: Node's own resolution, interop, format and the file's own text", async () => {
    const id = 'cli/light-runner-modules'
    const run = await provinoOn(id, { parent: PARENT })
    assertLightRunnerRun(
      id,
      run,
      testsOf(run.fixture.golden.observed?.json?.['.harness-out/jest.json']).map(({ title }) => ({
        numPassingAsserts: 1,
        fullName: title,
      })),
    )
  })

  it('cli/light-runner-no-timeout: no deadline on a test or a hook', async () => {
    const id = 'cli/light-runner-no-timeout'
    const run = await provinoOn(id, { parent: PARENT })
    assertLightRunnerRun(id, run, [
      { numPassingAsserts: 1, fullName: 'a test that runs past testTimeout passes' },
    ])
  })

  it('cli/light-runner-explicit-timeout: no deadline from a test or hook timeout argument, and no jest.setTimeout', async () => {
    const id = 'cli/light-runner-explicit-timeout'
    const run = await provinoOn(id, { parent: PARENT })
    assertLightRunnerRun(
      id,
      run,
      testsOf(run.fixture.golden.observed?.json?.['.harness-out/jest.json']).map(({ title }) => ({
        numPassingAsserts: 1,
        fullName: title,
      })),
    )
  })

  it('cli/light-runner-setup-files: a setup file runs once per worker, its default export is called, its hooks are dropped', async () => {
    const id = 'cli/light-runner-setup-files'
    const run = await provinoOn(id, { parent: PARENT })
    assertLightRunnerRun(
      id,
      run,
      testsOf(run.fixture.golden.observed?.json?.['.harness-out/jest.json']).map(({ title }) => ({
        numPassingAsserts: 1,
        fullName: title,
      })),
    )
  })

  it('cli/light-runner-setup-throws: a setup that throws fails its file, and the next file sets the worker up again from the first setup file', async () => {
    const id = 'cli/light-runner-setup-throws'
    const run = await provinoOn(id, { parent: PARENT })
    assertLightRunnerRun(
      id,
      run,
      testsOf(run.fixture.golden.observed?.json?.['.harness-out/jest.json']).map(({ title }) => ({
        numPassingAsserts: 1,
        fullName: title,
      })),
    )
  })

  it('cli/light-runner-setup-serializer: a serializer the setup adds applies to every file, one a test file adds to that file alone', async () => {
    const id = 'cli/light-runner-setup-serializer'
    const run = await provinoOn(id, { parent: PARENT })
    assertLightRunnerRun(
      id,
      run,
      testsOf(run.fixture.golden.observed?.json?.['.harness-out/jest.json']).map(({ title }) => ({
        numPassingAsserts: 1,
        fullName: title,
      })),
    )
  })
})
