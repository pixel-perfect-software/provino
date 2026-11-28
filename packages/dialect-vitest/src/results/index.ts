// `@provino/dialect-vitest/results` (B25g, T11.16, D171): Vitest 5.0.5's machine-read results and its
// node-side reporters, built from the run's events in the coordinator: `json`, `junit`,
// `github-actions`, and a host for custom reporter modules. Loaded only when a run asks for one of
// them, never by a worker.
export {
  createVitestGitHubActions,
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
  type VitestJUnitClassnameVariables,
  type VitestJUnitOptions,
  type VitestJUnitRun,
  type VitestJUnitSuiteNameVariables,
} from './junit.ts'
export {
  createVitestList,
  fileLines,
  type VitestListCollector,
  type VitestListedFile,
  type VitestListedTest,
  type VitestListOptions,
} from './list.ts'
export { loadVitestReporter } from './load-reporter.ts'
export { type VitestReportFileOptions, vitestReportFile } from './report-file.ts'
export {
  type VitestHostedProject,
  VitestReporterHostError,
  type VitestReporterHostErrorCode,
  type VitestTestCase,
  type VitestTestDiagnostic,
  type VitestTestModule,
  type VitestTestProject,
  type VitestTestResult,
  type VitestTestSuite,
} from './reported-tasks.ts'
export {
  createVitestReporterHost,
  type VitestReportedHook,
  type VitestReporter,
  type VitestReporterHostOptions,
} from './reporter-host.ts'
export { createVitestRunFold, type VitestAnnotation, type VitestRunFold } from './run-state.ts'
