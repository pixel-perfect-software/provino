import type { AggregatedResult, FormattedTestResults } from '@jest/test-result'
import type { NormalizedRun, NormalizedTest, TestIdentity, TestStatus } from '@provino/types'
import type { JestConvertOptions } from './convert-options.ts'
import { HarnessError } from './errors.ts'
import {
  assembleFile,
  assembleTest,
  attachConsole,
  type Conversion,
  countersOf,
  errorOf,
  jsonFile,
  type RawFile,
  runOf,
  startConversion,
} from './internal/convert.ts'
import { finiteNumber, isRecord, prop } from './internal/guards.ts'
import type { SidecarProjectMark } from './internal/sidecar-format.ts'

type JestFile =
  | AggregatedResult['testResults'][number]
  | FormattedTestResults['testResults'][number]
type Allocate = (titles: readonly string[]) => TestIdentity
type AnyAssertion =
  | AggregatedResult['testResults'][number]['testResults'][number]
  | FormattedTestResults['testResults'][number]['assertionResults'][number]

function mapStatus(status: AnyAssertion['status']): TestStatus {
  switch (status) {
    case 'passed':
      return 'passed'
    case 'failed':
      return 'failed'
    case 'todo':
      return 'todo'
    // `pending` is what Jest 30 (jest-circus) reports for `it.skip`, `xit` and tests filtered out
    // by `.only` or `-t`. `skipped` and `disabled` are the legacy jasmine words.
    case 'pending':
    case 'skipped':
    case 'disabled':
    // `focused` is a file-level word in Jest 30 ("passed, but some tests did not run"); on a test
    // it can only mean the test was left out by a focus filter.
    case 'focused':
      return 'skipped'
    default: {
      const unexpected: never = status
      throw new HarnessError('HARNESS_UNKNOWN_STATUS', `unknown Jest test status: ${unexpected}`)
    }
  }
}

/** `failureDetails[i].matcherResult.name`, which `--json` carries but the types don't declare. */
function matcherName(details: unknown, index: number): string | undefined {
  if (!Array.isArray(details)) return undefined
  const detail: unknown = details[index]
  if (!isRecord(detail)) return undefined
  const result = detail.matcherResult
  if (!isRecord(result)) return undefined
  return typeof result.name === 'string' && result.name !== '' ? result.name : undefined
}

function convertAssertion(
  assertion: AnyAssertion,
  allocate: Allocate,
  conversion: Conversion,
): NormalizedTest {
  const details = prop(assertion, 'failureDetails')
  const passingAssertions = finiteNumber(prop(assertion, 'numPassingAsserts'))
  const invocations = finiteNumber(prop(assertion, 'invocations'))
  return assembleTest(assertion, allocate, conversion, {
    status: mapStatus(assertion.status),
    matcherOf: (index) => matcherName(details, index),
    extra: {
      ...(passingAssertions === undefined ? {} : { passingAssertions }),
      ...(invocations !== undefined && invocations > 1 ? { retries: invocations - 1 } : {}),
      ...(prop(assertion, 'failing') === true ? { expectedToFail: true } : {}),
    },
  })
}

function rawFile(file: JestFile, conversion: Conversion): RawFile {
  const convert = (assertion: AnyAssertion, allocate: Allocate): NormalizedTest =>
    convertAssertion(assertion, allocate, conversion)
  if ('testFilePath' in file) {
    // The reporter shape (`AggregatedResult`): the status is derived the way Jest's own
    // `formatTestResults` derives it.
    const execError = file.testExecError
    const status =
      execError || file.numFailingTests > 0 ? 'failed' : file.skipped ? 'skipped' : 'passed'
    const duration = finiteNumber(file.perfStats.end - file.perfStats.start)
    return {
      path: file.testFilePath,
      status,
      message: file.failureMessage ?? execError?.message ?? '',
      ...(duration === undefined ? {} : { durationMs: duration }),
      tests: (allocate) => file.testResults.map((a) => convert(a, allocate)),
    }
  }
  // The `--json` shape. `focused` means every test passed but some did not run.
  return jsonFile(file, file.status === 'focused' ? 'passed' : file.status, convert)
}

function assertionsOf(file: JestFile): readonly AnyAssertion[] {
  return 'testFilePath' in file ? file.testResults : file.assertionResults
}

/**
 * The last tie-break: everything that reaches the converted file and its tests (durations
 * excluded), so two entries equal on it convert to the same output and a tie never shows. It
 * includes the outcome, so it only orders entries that the project and the structural key leave
 * tied, which is the no-marks fallback for a file declared twice.
 */
function fullContentKey(file: JestFile): string {
  const reporter = 'testFilePath' in file
  return JSON.stringify([
    reporter ? (file.failureMessage ?? '') : file.message,
    reporter ? (file.testExecError?.message ?? null) : null,
    reporter ? file.skipped : file.status,
    reporter ? file.numFailingTests : null,
    assertionsOf(file).map((a) => [
      a.ancestorTitles,
      a.title,
      a.status,
      a.failureMessages,
      (a.failureMessages ?? []).map((_, i) => matcherName(prop(a, 'failureDetails'), i) ?? null),
      a.location ?? null,
      finiteNumber(prop(a, 'numPassingAsserts')) ?? null,
      finiteNumber(prop(a, 'invocations')) ?? null,
      prop(a, 'failing') === true,
    ]),
  ])
}

/**
 * What orders two results of one file when no project says which is which: what the tests are
 * called and where they are, and nothing a run's outcome changes. A failure (the file's message, a
 * test's status, failure messages, matcher names) or what a failure cuts short (passing-assertion
 * counts, retries) must never be in it: the reference and the candidate fail differently, and a
 * key that moved with the failure would pair one project's instance with another's. Entries equal
 * on this key are ordered by `fullContentKey`, so the same outcomes always give the same order;
 * only then can a failure move an instance, which is the limit of this fallback.
 */
function resultOrderKey(file: JestFile): string {
  return JSON.stringify(
    assertionsOf(file).map((a) => [
      a.ancestorTitles,
      a.title,
      a.location ?? null,
      prop(a, 'failing') === true,
    ]),
  )
}

/** The project of each result of `path`, in listing order, when the sidecar has one per result. */
function projectKeys(
  path: string,
  count: number,
  marks: readonly SidecarProjectMark[],
): string[] | undefined {
  const own = marks.filter((mark) => mark.file === path)
  if (own.length !== count) return undefined
  return own.map((mark) =>
    JSON.stringify([mark.project.name, mark.project.rootDir, mark.project.id]),
  )
}

const FILE_STATUS_RANK = { failed: 0, passed: 1, skipped: 2 } as const

function filePath(file: JestFile): string {
  return 'testFilePath' in file ? file.testFilePath : file.name
}

/**
 * A file that several projects of one config all match (a `*.server.test.tsx` in a jsdom and a node
 * project) is listed once per project, with nothing in the JSON to say which project. Two entries
 * of one path would share every test key, so the entries become one file: its tests in a fixed
 * order (by content, never by the order Jest finished them in), counted on by `dupIndex`, and
 * its status the worst of the entries, its message the distinct file-level messages joined, its
 * duration their sum, and a crash in any entry makes it crashed.
 */
function mergeRepeatedFiles(
  files: readonly JestFile[],
  conversion: Conversion,
  marks: readonly SidecarProjectMark[],
): RawFile[] {
  const byPath = new Map<string, JestFile[]>()
  for (const file of files) {
    const path = filePath(file)
    const group = byPath.get(path)
    if (group === undefined) byPath.set(path, [file])
    else group.push(file)
  }
  return [...byPath.values()].map((group) => {
    const [only, ...rest] = group
    if (only === undefined) throw new HarnessError('HARNESS_RESULT_INVALID', 'an empty file group')
    if (rest.length === 0) return rawFile(only, conversion)
    // One mark per result, in the order Jest reported them (the order of `--json`): the project
    // decides the order, so it is the same on the reference and the candidate whatever failed.
    const projects = projectKeys(filePath(only), group.length, marks)
    const entries = group
      .map((file, index) => {
        const raw = rawFile(file, conversion)
        return {
          project: projects?.[index] ?? '',
          key: resultOrderKey(file),
          full: fullContentKey(file),
          raw,
          crashed: raw.status === 'failed' && assertionsOf(file).length === 0,
        }
      })
      .toSorted(
        (a, b) =>
          (a.project < b.project ? -1 : a.project > b.project ? 1 : 0) ||
          (a.key < b.key ? -1 : a.key > b.key ? 1 : 0) ||
          (a.full < b.full ? -1 : a.full > b.full ? 1 : 0),
      )
    const raws = entries.map((entry) => entry.raw)
    const first = raws.toSorted(
      (a, b) => FILE_STATUS_RANK[a.status] - FILE_STATUS_RANK[b.status],
    )[0]
    if (first === undefined) throw new HarnessError('HARNESS_RESULT_INVALID', 'an empty file group')
    // A crash is decided per entry, before the merge hides it behind another entry's tests; its
    // message is the file's, as it is for an unmerged crash.
    const crashes = entries.filter((entry) => entry.crashed)
    const crashed = crashes.length > 0
    const messages = [
      ...new Set(
        (crashed ? crashes : entries)
          .map((entry) => entry.raw.message)
          .filter((m) => m.trim() !== ''),
      ),
    ]
    const durations = raws.flatMap((raw) => (raw.durationMs === undefined ? [] : [raw.durationMs]))
    return {
      path: first.path,
      status: first.status,
      message: messages.join('\n\n'),
      ...(crashed ? { crashed } : {}),
      // The projects ran as separate suites, one after another in time spent.
      ...(durations.length === 0 ? {} : { durationMs: durations.reduce((a, b) => a + b, 0) }),
      tests: (allocate) => raws.flatMap((raw) => raw.tests(allocate)),
    }
  })
}

/**
 * Converts Jest's JSON to a `NormalizedRun`. Both shapes work: `--json` (`name`,
 * `assertionResults`) and the reporter's `AggregatedResult` (`testFilePath`, `testResults`).
 * A failed file with no tests becomes `crashed` with a `fileError`. Console output is not in either
 * shape: it comes from the sidecar reporter through `opts.console`, per file, and is absent
 * without it.
 * @public
 */
export function convertJest(
  input: AggregatedResult | FormattedTestResults,
  opts: JestConvertOptions,
): NormalizedRun {
  const conversion = startConversion(opts)
  const files = attachConsole(
    mergeRepeatedFiles(input.testResults, conversion, opts.projects ?? []).map((raw) =>
      assembleFile(raw, conversion),
    ),
    conversion,
  )
  const runExecError = 'runExecError' in input ? input.runExecError : undefined
  const runErrors = runExecError
    ? [errorOf(runExecError.stack ?? runExecError.message, conversion)]
    : []
  return runOf(
    {
      runner: 'jest',
      files,
      startTime: input.startTime,
      counters: countersOf(input.snapshot),
      runErrors,
      success: input.success,
    },
    opts,
  )
}
