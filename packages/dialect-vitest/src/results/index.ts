// `@provino/dialect-vitest/results` (B25g, T11.16, D171): Vitest 5.0.5's machine-read results and its
// node-side reporters, built from the run's events in the coordinator: `json`, `junit`,
// `github-actions`, and a host for custom reporter modules. Loaded only when a run asks for one of
// them, never by a worker.
export {
  createVitestGitHubActions,
  formatMessage,
  type VitestGitHubActionsOptions,
  type VitestGitHubActionsRun,
  type VitestJobSummaryFileLinks,
} from './github-actions.ts'
export {
  createVitestResults,
  type VitestJsonAssertionResult,
  type VitestJsonResults,
  type VitestJsonStatus,
  type VitestJsonTestResult,
  type VitestResults,
  type VitestResultsOptions,
  type VitestSnapshotSummary,
} from './json.ts'
export {
  createVitestJUnit,
  escapeXML,
  executionTime,
  type VitestJUnit,
  type VitestJUnitClassnameVariables,
  type VitestJUnitOptions,
  type VitestJUnitRun,
  type VitestJUnitSuiteNameVariables,
} from './junit.ts'
export {
  printVitestError,
  type VitestPrintedError,
  type VitestStackFrame,
} from './print-error.ts'
export {
  VitestReporterHostError,
  type VitestReporterHostErrorCode,
  VitestTestCase,
  VitestTestCollection,
  type VitestTestDiagnostic,
  VitestTestModule,
  VitestTestProject,
  type VitestTestResult,
  VitestTestSuite,
} from './reported-tasks.ts'
export {
  createVitestReporterHost,
  type VitestReportedHook,
  type VitestReporter,
  type VitestReporterHostOptions,
} from './reporter-host.ts'
