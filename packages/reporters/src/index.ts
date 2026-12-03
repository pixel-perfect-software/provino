// @provino/reporters: the reporter bus and the built-in reporters: `default`, `verbose`, `dot`,
// `agent` (text), `normalized-json` (the `NormalizedRun`), `junit` and
// `github-actions` (T9.7), with the detection they follow (a terminal, CI, an agent, colour).
// `blob` and the merge of its files (T9.8) are `@provino/reporters/blob`.
export { agentReporter } from './agent/reporter.ts'
export { DEFAULT_BLOB_DIR } from './blob-dir.ts'
export { createReporterBus, type ReporterBusHandle } from './bus.ts'
export { defaultReporter } from './default/reporter.ts'
export { defineReporter } from './define.ts'
export { dotReporter } from './dot/reporter.ts'
export {
  AGENT_VARIABLES,
  type DetectOptions,
  detectOutput,
  type EnvVars,
  isCi,
  OUTPUT_VARIABLES,
  type OutputEnvironment,
  type OutputStream,
} from './environment.ts'
export {
  type GitHubActionsReporterOptions,
  githubActionsReporter,
  type HostGitHubActionsReporterOptions,
} from './github-actions/reporter.ts'
export {
  type HostJUnitReporterOptions,
  type JUnitReporterOptions,
  junitReporter,
} from './junit/reporter.ts'
export { NEUTRAL_REPORT } from './neutral-report.ts'
export {
  type HostNormalizedJsonReporterOptions,
  type NormalizedJsonReporterOptions,
  normalizedJsonReporter,
} from './normalized-json/reporter.ts'
export type { TextSink } from './sink.ts'
export { createStyle } from './style.ts'
export { type SummaryReporterOptions, summaryReporter } from './summary/reporter.ts'
export type { ConsoleEntry } from './text/console.ts'
export type {
  FailureTextBlock,
  HostTextReporterOptions,
  TextReporterOptions,
} from './text/reporter.ts'
export { verboseReporter } from './verbose/reporter.ts'
