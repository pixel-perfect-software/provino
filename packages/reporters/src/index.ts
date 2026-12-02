// @provino/reporters: the reporter bus and the built-in reporters: `default`, `verbose`, `dot`,
// `agent` (text), `json` (the `NormalizedRun`, also `normalized-json`), `junit` and
// `github-actions` (T9.7), with the detection they follow (a terminal, CI, an agent, colour).
// `blob` and the merge of its files (T9.8).
export { agentReporter } from './agent/reporter.ts'
export {
  BLOB_FORMAT,
  BlobError,
  type BlobErrorCode,
  type BlobHeader,
  type BlobMerge,
  type BlobReporter,
  type BlobReporterOptions,
  blobFileName,
  blobReporter,
  type LoadedBlob,
  mergeBlobs,
  readBlob,
  readBlobDirectory,
} from './blob/index.ts'
export { createReporterBus, type ReporterBusHandle } from './bus.ts'
export { type DefaultReporterOptions, defaultReporter } from './default/reporter.ts'
export { defineReporter } from './define.ts'
export { dotReporter } from './dot/reporter.ts'
export {
  AGENT_VARIABLES,
  type DetectOptions,
  detectOutput,
  type Environment,
  isCi,
  OUTPUT_VARIABLES,
  type OutputEnvironment,
  type OutputStream,
} from './environment.ts'
export {
  type GitHubActionsReporterOptions,
  githubActionsReporter,
} from './github-actions/reporter.ts'
export { type JUnitReporterOptions, junitReporter } from './junit/reporter.ts'
export {
  jsonReporter,
  type NormalizedJsonReporterOptions,
  normalizedJsonReporter,
} from './normalized-json/reporter.ts'
export type { TextSink } from './sink.ts'
export { createStyle, type Style } from './style.ts'
export { type SummaryReporterOptions, summaryReporter } from './summary/reporter.ts'
export type { ConsoleEntry } from './text/console.ts'
export type { FailureTextBlock, TextReporterOptions } from './text/reporter.ts'
export { verboseReporter } from './verbose/reporter.ts'
