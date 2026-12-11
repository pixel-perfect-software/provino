import { mkdir, readFile, realpath, rm } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { dirname, join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import {
  convertJest,
  HarnessError,
  parseJestJson,
  parseNormalizedRun,
  parseVitestJson,
  readRunEnvironment,
  SIDECAR_ENV,
  sidecarReporterPath,
} from '@provino/harness'
import { defaultMaxWorkers } from '@provino/orchestrator'
import type { NormalizedRun } from '@provino/types'
import {
  checkMs,
  DEFAULT_RUN_TIMEOUT_MS,
  describeDuration,
  exitCodeOf,
  runPlanned,
  TIMEOUT_EXIT_CODE,
} from './exec.ts'
import type { ProvinoIsolation } from './generators/render.ts'
import { errorMessage, hasCode } from './internal/guards.ts'
import {
  type BenchPaths,
  type BenchPool,
  type BinKind,
  DEFAULT_PATHS,
  expectedTests,
  isProvinoRunner,
  planVariant,
  type RunnerName,
  type RunnerVariant,
  runsAsJest,
  type SuiteSpec,
  suiteDir,
  variantName,
} from './suites.ts'

/**
 * The totals both Jest's `--json` and Vitest's JSON reporter put at the top of their output.
 * @public
 */
export interface TestSummary {
  readonly total: number
  readonly passed: number
  readonly failed: number
  readonly success: boolean
}

/**
 * What the check reads of a parsed report, which both runners write in this shape.
 * @public
 */
export interface Report {
  readonly numTotalTests: number
  readonly numPassedTests: number
  readonly numFailedTests: number
  readonly success: boolean
  readonly testResults: readonly {
    readonly name: string
    readonly status: string
    readonly message: string
    readonly assertionResults: readonly {
      readonly title: string
      readonly fullName?: string
      readonly status: string
      readonly failureMessages?: readonly (string | null)[] | null
    }[]
  }[]
}

/**
 * A Provino run as a report: Provino writes its own model (`normalized-json`), so the check reads
 * it the way it reads the others. A crashed file is a failed file, with its error as the message.
 */
function reportOfRun(run: NormalizedRun): Report {
  const tests = run.files.flatMap((file) => file.tests)
  const count = (status: string): number => tests.filter((test) => test.status === status).length
  return {
    numTotalTests: tests.length,
    numPassedTests: count('passed'),
    numFailedTests: count('failed'),
    success: run.success,
    testResults: run.files.map((file) => ({
      name: file.file,
      status: file.status === 'crashed' ? 'failed' : file.status,
      message: file.fileError?.message ?? '',
      assertionResults: file.tests.map((test) => ({
        title: test.id.path.at(-1) ?? '',
        fullName: test.id.path.join(' '),
        status: test.status,
        failureMessages: test.errors.map((error) => error.message),
      })),
    })),
  }
}

type ReporterSetup = {
  readonly args: (outputFile: string) => readonly string[]
  readonly parse: (text: string, source: string) => Parsed
}

// `provino vitest` is asked as Vitest is, and its report is held to Vitest's shape (T11.16).
const VITEST_REPORTER: ReporterSetup = {
  args: (outputFile) => ['--reporter=json', `--outputFile=${outputFile}`],
  parse: (text, source) => ({ report: parseVitestJson(text, source), parsed: {} }),
}

// Both Provino runners write the same model, and `parsed.provino` holds it for either. The check
// adds `--no-cache` to the flags that ask for it (`reportArgs`).
const PROVINO_REPORTER: ReporterSetup = {
  args: (outputFile) => [
    '--reporter',
    'default',
    '--reporter',
    'normalized-json',
    '--outputFile',
    outputFile,
  ],
  parse: (text, source) => {
    const provino = parseNormalizedRun(text, source)
    return { report: reportOfRun(provino), parsed: { provino } }
  },
}

// How each runner is asked for a report and how the report is parsed. Provino is asked for both
// reporters: the console one is what a person reads, the JSON one is what the check judges.
const REPORTERS: Readonly<Record<RunnerName, ReporterSetup>> = {
  jest: {
    args: (outputFile) => ['--json', `--outputFile=${outputFile}`],
    parse: (text, source) => {
      const jest = parseJestJson(text, source)
      return { report: jest, parsed: { jest } }
    },
  },
  vitest: VITEST_REPORTER,
  'provino-vitest': VITEST_REPORTER,
  provino: PROVINO_REPORTER,
  'provino-native': PROVINO_REPORTER,
}

/**
 * What a parsed report came from, for a caller that needs the original (the parity check compares
 * Jest's JSON and Provino's `NormalizedRun`, not the `Report` view of them).
 * @public
 */
export interface ParsedReport {
  readonly jest?: ReturnType<typeof parseJestJson>
  readonly provino?: NormalizedRun
}

/** A parsed report: the `Report` view the check judges, and the original where one is kept. */
interface Parsed {
  readonly report: Report
  readonly parsed: ParsedReport
}

/** What reading a report found: the report, or why there is none (`invalid` is set for a file that exists but isn't this runner's report). */
interface ReportRead {
  readonly report?: Report
  readonly parsed?: ParsedReport
  readonly invalid?: string
}

async function loadReport(runner: RunnerName, path: string, viaJest = false): Promise<ReportRead> {
  try {
    const read = REPORTERS[viaJest ? 'jest' : runner].parse(await readFile(path, 'utf8'), path)
    // Jest's JSON of a `provino jest` run: `parsed.jest` is converted by the caller.
    return read
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return {}
    if (hasCode(error, 'HARNESS_RESULT_INVALID')) return { invalid: errorMessage(error) }
    throw error
  }
}

/**
 * Where Jest's sidecar goes, beside its report (`jest.json` and `jest.console.jsonl`): the project
 * marks that tell apart the results of a file several projects run.
 * @public
 */
export function sidecarFileOf(reportPath: string): string {
  return reportPath.replace(/\.json$/, '.console.jsonl')
}

/**
 * The flags that ask a runner to write its report to `outputFile`, in the shape `readParsedReport`
 * reads. Provino is asked for both reporters; the check adds `--no-cache` of its own.
 * @public
 */
export function reportArgs(
  runner: RunnerName,
  outputFile: string,
  viaJest = false,
): readonly string[] {
  return REPORTERS[viaJest ? 'jest' : runner].args(outputFile)
}

/**
 * Reads the report a runner wrote at `path`. A report that was never written, or that is not this
 * runner's report, is `undefined`; any other failure to read it is thrown.
 * @public
 */
export async function readReport(runner: RunnerName, path: string): Promise<Report | undefined> {
  return (await loadReport(runner, path)).report
}

/**
 * Reads the report a runner wrote at `path` as the original it was parsed from (Jest's JSON, or
 * Provino's `NormalizedRun`; `undefined` for a report that was never written or is not this
 * runner's, and for Vitest's, which keeps no original).
 * @public
 */
export async function readParsedReport(
  runner: RunnerName,
  path: string,
  viaJest = false,
): Promise<ParsedReport | undefined> {
  return (await loadReport(runner, path, viaJest)).parsed
}

/**
 * The totals of a report.
 * @public
 */
export function summarize(report: Report): TestSummary {
  return {
    total: report.numTotalTests,
    passed: report.numPassedTests,
    failed: report.numFailedTests,
    success: report.success,
  }
}

/**
 * What is wrong with a runner's run of a suite, as sentences; empty if it passed. A suite passes
 * when the runner exited 0 and reported success, with exactly the expected number of tests, all
 * passed.
 * @public
 */
export function checkProblems(
  exitCode: number,
  summary: TestSummary | undefined,
  expected: number,
): readonly string[] {
  const problems: string[] = []
  if (exitCode !== 0) problems.push(`exited ${exitCode}`)
  if (summary === undefined) {
    problems.push('wrote no readable JSON report')
    return problems
  }
  if (!summary.success) problems.push('reported failure')
  if (summary.total !== expected) {
    problems.push(`ran ${summary.total} tests, expected ${expected}`)
  }
  if (summary.passed !== expected) {
    problems.push(`${summary.passed} tests passed, expected ${expected}`)
  }
  if (summary.failed > 0) problems.push(`${summary.failed} tests failed`)
  return problems
}

function firstLine(message: string | null | undefined): string {
  return (
    stripVTControlCharacters(message ?? '')
      .split('\n')
      .find((line) => line.trim() !== '')
      ?.trim() ?? '(no message)'
  )
}

/**
 * Up to `limit` failures from a report, each as `file > test: first line of the message`, or
 * `file: first line` for a file that failed without a failed test.
 * @public
 */
export function failureDetails(report: Report, limit = 3): readonly string[] {
  const out: string[] = []
  for (const file of report.testResults) {
    if (file.status !== 'failed') continue
    const failed = file.assertionResults.filter((assertion) => assertion.status === 'failed')
    if (failed.length === 0) out.push(`${file.name}: ${firstLine(file.message)}`)
    for (const assertion of failed) {
      const name = assertion.fullName ?? assertion.title
      out.push(`${file.name} > ${name}: ${firstLine(assertion.failureMessages?.[0])}`)
    }
    if (out.length >= limit) break
  }
  return out.slice(0, limit)
}

/**
 * The outcome of checking one runner on a suite.
 * @public
 */
export interface CheckResult {
  readonly runner: RunnerName
  /** What was run: the runner, then its chosen isolation tier and pool (`provino-native (none, threads)`). */
  readonly label: string
  readonly version: string
  readonly ok: boolean
  readonly exitCode: number
  readonly wallMs: number
  readonly summary: TestSummary | undefined
  readonly problems: readonly string[]
  /** The first failures from the report, and for a run that wrote no report, the output's tail. */
  readonly details: readonly string[]
  /** Facts about the run worth printing next to the verdict, e.g. Provino's worker count. */
  readonly notes: readonly string[]
  /** The report as parsed, where the run wrote a valid one (for `checkStatusParity`). */
  readonly parsed?: ParsedReport
  /** A `provino jest` run: its `parsed.provino` is Jest's JSON converted; parity never reads `<runner>.json` for it. */
  readonly viaJest?: boolean
  /** Why a `viaJest` run has no report to compare. */
  readonly parityUnavailable?: string
}

/**
 * What the check says of a Provino run besides the verdict: how many workers it ran with (it is
 * never passed `--maxWorkers`, so the default is part of what is checked; the bench computes it
 * the way the pool does, on the same machine), and, once its JSON was read, that the JSON passed
 * `parseNormalizedRun`.
 */
function provinoNotes(parsed: boolean): readonly string[] {
  const notes = [
    `maxWorkers ${defaultMaxWorkers()}: the default, ${availableParallelism()} cores - 1 and at least 1 (no --maxWorkers passed)`,
  ]
  if (parsed) notes.push('normalized-json: schema valid (parseNormalizedRun accepted it)')
  return notes
}

/**
 * Runs a suite once under a runner with a report, and judges it. The report goes to
 * `<suite>/check/<runner>.json`. A run that takes longer than `timeoutMs` (default
 * `DEFAULT_RUN_TIMEOUT_MS`) has its whole process group killed and fails the check with exit
 * `TIMEOUT_EXIT_CODE`. A Provino run is judged on the same terms as the others, after its
 * `normalized-json` passes `parseNormalizedRun`; a file that doesn't is named in `details`.
 * @public
 */
export async function checkRunner(
  spec: SuiteSpec,
  runner: RunnerName,
  options?: {
    readonly paths?: BenchPaths
    readonly timeoutMs?: number
    readonly bin?: BinKind
    readonly isolation?: ProvinoIsolation
    readonly pool?: BenchPool
  },
): Promise<CheckResult> {
  const paths = options?.paths ?? DEFAULT_PATHS
  const timeoutMs = options?.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS
  checkMs(timeoutMs, 'timeoutMs', 1)
  const variant: RunnerVariant = {
    runner,
    ...(options?.isolation === undefined ? {} : { isolation: options.isolation }),
    ...(options?.pool === undefined ? {} : { pool: options.pool }),
  }
  const label = variantName(variant)
  // One report a variant: `provino-native-none-threads.json`.
  const reportName = [runner, variant.isolation, variant.pool].filter(Boolean).join('-')
  const reportPath = join(suiteDir(spec, paths.suitesRoot), 'check', `${reportName}.json`)
  // `provino jest` (the realm leg of a jsdom suite) writes Jest's JSON, not `normalized-json`.
  const viaJest = runsAsJest(spec, runner, options?.isolation ?? 'registry')
  const plan = planVariant(spec, variant, {
    paths,
    // A check always runs every file, in the order it computes, from scratch: no results cache.
    extraArgs: [
      ...reportArgs(runner, reportPath, viaJest),
      ...(isProvinoRunner(runner) ? ['--no-cache'] : []),
      // Jest also writes the sidecar, whose project marks let `referenceRun` pair the results of a
      // file declared twice by project, not by finish order.
      ...(runner === 'jest'
        ? ['--reporters=default', `--reporters=${sidecarReporterPath('jest')}`]
        : []),
    ],
    ...(options?.bin === undefined ? {} : { bin: options.bin }),
  })
  await mkdir(dirname(reportPath), { recursive: true })
  await rm(reportPath, { force: true })

  const run = await runPlanned(
    runner === 'jest'
      ? { ...plan, env: { ...plan.env, [SIDECAR_ENV]: sidecarFileOf(reportPath) } }
      : plan,
    timeoutMs,
  )

  const exitCode = run.timedOut ? TIMEOUT_EXIT_CODE : exitCodeOf(run.exitCode, run.signal)
  const read = await loadReport(runner, reportPath, viaJest)
  const { report, invalid } = read
  let { parsed } = read
  let parityUnavailable: string | undefined
  if (viaJest) {
    // The candidate's own report, converted as Jest's is, so parity compares Jest with this leg and
    // never reads another tier's `provino.json`.
    const jestJson = parsed?.jest
    parsed = undefined
    if (jestJson === undefined) {
      parityUnavailable = `${label} wrote no valid report`
    } else {
      try {
        parsed = {
          provino: convertJest(jestJson, {
            rootDir: await realpath(plan.cwd),
            suite: spec.name,
            runnerVersion: plan.version,
            env: readRunEnvironment({ jest: plan.version, provino: plan.version }),
          }),
        }
      } catch (error) {
        if (!(error instanceof HarnessError)) throw error
        parityUnavailable = `${error.code}: ${error.message}`
      }
    }
  }
  const summary = report === undefined ? undefined : summarize(report)
  const problems = [...checkProblems(exitCode, summary, expectedTests(spec))]
  if (run.timedOut) problems.push(`timed out after ${describeDuration(timeoutMs)} and was killed`)
  for (const problem of run.problems) problems.push(`could not stop the process group: ${problem}`)
  const failures = report === undefined ? [] : failureDetails(report)
  const details =
    problems.length === 0
      ? []
      : [
          ...(invalid === undefined ? [] : [`${runner}'s report is not valid: ${invalid}`]),
          ...(failures.length > 0 ? failures : [`output tail:\n${run.output}`]),
        ]
  return {
    runner,
    label,
    version: plan.version,
    ok: problems.length === 0,
    exitCode,
    wallMs: run.wallMs,
    summary,
    problems,
    details,
    notes: isProvinoRunner(runner)
      ? [
          ...(plan.bin === 'built' ? ['bin: built (dist/cli.js, no source condition)'] : []),
          ...(viaJest
            ? [
                "provino jest: the report is Jest's --json (normalized-json is not written); maxWorkers is Jest's normalized value (no --maxWorkers passed)",
              ]
            : provinoNotes(report !== undefined)),
        ]
      : [],
    ...(parsed === undefined ? {} : { parsed }),
    ...(viaJest ? { viaJest } : {}),
    ...(parityUnavailable === undefined ? {} : { parityUnavailable }),
  }
}
