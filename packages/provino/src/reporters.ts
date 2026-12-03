/**
 * The built-in reporters, and what a custom reporter is written against.
 *
 * @remarks
 * A reporter is an object of handlers for run events; `defineReporter` checks one. The text
 * reporters (`defaultReporter`, `verboseReporter`, `agentReporter`, `dotReporter`),
 * `junitReporter`, `githubActionsReporter` and `normalizedJsonReporter` are the ones `provino
 * run --reporter` names. `detectOutput` reports whether the output is a terminal, a CI log or an
 * agent's, and whether colour is on.
 *
 * @packageDocumentation
 */
// `provino/reporters`: the built-in reporters and what a custom one is written against. The
// text, `junit` and `github-actions` reporters built here get the neutral `report` policy slice;
// what a dialect adds to them (its slice, its own failure and summary text) is the host's
// (`provino`'s `reportersFor`), never an option here.
import {
  type GitHubActionsReporterOptions,
  agentReporter as hostAgentReporter,
  defaultReporter as hostDefaultReporter,
  dotReporter as hostDotReporter,
  githubActionsReporter as hostGitHubActionsReporter,
  junitReporter as hostJUnitReporter,
  normalizedJsonReporter as hostNormalizedJsonReporter,
  verboseReporter as hostVerboseReporter,
  type JUnitReporterOptions,
  NEUTRAL_REPORT,
  type NormalizedJsonReporterOptions,
  type TextReporterOptions,
} from '@provino/reporters'
import type { Reporter } from '@provino/types'

export {
  createStyle,
  type DetectOptions,
  defineReporter,
  detectOutput,
  type EnvVars,
  type GitHubActionsReporterOptions,
  type JUnitReporterOptions,
  type NormalizedJsonReporterOptions,
  type OutputEnvironment,
  type OutputStream,
  type TextReporterOptions,
  type TextSink,
} from '@provino/reporters'

/**
 * The default reporter: Jest-like text. Per file, a `PASS` or `FAIL` line (none for a file whose
 * every test is skipped) with the file's console output under it and, for a failure, each failed
 * test's title with its errors; at the end `Test Suites:`, `Tests:` and `Time:`. With `live`,
 * the running files are a block at the bottom, redrawn in place; with `color`, the status words
 * and counts are coloured. One reporter serves one run at a time.
 * @public
 */
export function defaultReporter(options: TextReporterOptions): Reporter {
  return hostDefaultReporter({ ...options, report: NEUTRAL_REPORT })
}

/**
 * The verbose reporter: as `defaultReporter`, with each file's tests listed under its header.
 * @public
 */
export function verboseReporter(options: TextReporterOptions): Reporter {
  return hostVerboseReporter({ ...options, report: NEUTRAL_REPORT })
}

/**
 * The dot reporter: one character per test as it ends (`.` passed, `F` failed, `-` skipped or
 * todo), wrapped at `columns`; then the failed files and the totals.
 * @public
 */
export function dotReporter(options: TextReporterOptions): Reporter {
  return hostDotReporter({ ...options, report: NEUTRAL_REPORT })
}

/**
 * The agent reporter, for a run an AI coding agent reads: only the files that failed and the
 * totals, no console output.
 * @public
 */
export function agentReporter(options: TextReporterOptions): Reporter {
  return hostAgentReporter({ ...options, report: NEUTRAL_REPORT })
}

/**
 * The GitHub Actions reporter: an `::error` annotation for each failed test, each file that failed
 * to run and each error outside any file. It prints nothing else.
 * @public
 */
export function githubActionsReporter(options: GitHubActionsReporterOptions): Reporter {
  return hostGitHubActionsReporter({ ...options, report: NEUTRAL_REPORT })
}

/**
 * The JUnit reporter: one XML document at the end of the run, to `outputFile` or `stream`.
 * @public
 */
export function junitReporter(options: JUnitReporterOptions): Reporter {
  return hostJUnitReporter({ ...options, report: NEUTRAL_REPORT })
}

/**
 * The normalized-json reporter: collects the run and, at the end, writes one `NormalizedRun` (the
 * model the harness's converters write for Jest and Vitest) to `outputFile` or `stream`. It reads
 * the machine, `CI` and the clock itself.
 * @public
 */
export function normalizedJsonReporter(options: NormalizedJsonReporterOptions): Reporter {
  return hostNormalizedJsonReporter(options)
}

// The types a reporter is written against, so a user needs no `@provino/types` (D234).
export type {
  CoverageMetric,
  CoverageSummary,
  CoverageTotals,
  FileInfo,
  FileResult,
  FileTask,
  HookKind,
  InlineSnapshotEdit,
  IstanbulFileCoverageData,
  IstanbulRange,
  JsonValue,
  LazyEvaluation,
  OpenHandle,
  Reporter,
  ReporterEvents,
  ReporterHandlers,
  RunEndReason,
  RunInfo,
  RunMode,
  RunSummary,
  RuntimeEvent,
  RuntimeEventOf,
  RuntimeEventType,
  RuntimeHookKind,
  SerializedError,
  SkipReason,
  SnapshotCounters,
  SnapshotFileReport,
  SnapshotRunSummary,
  SourceLocation,
  SourceMapV3,
  SuiteTask,
  TaskBase,
  TaskId,
  TaskNode,
  TaskResult,
  TaskState,
  TestTask,
  TextStyle,
  UnhandledErrorOrigin,
  WorkerExit,
} from '@provino/types'
