/**
 * Runs a project's tests from code, as `provino run` does.
 *
 * @remarks
 * `run` takes the options of the command line and resolves to the exit code and a summary. It
 * never calls `process.exit`. Bad input (a bad option, a config error) is printed to `stderr`
 * and resolves to exit code 2.
 *
 * @packageDocumentation
 */
// provino/node: run a project's tests from code, as `provino run` does. The rest of Track 1's
// `provino/node` (`createProvino()`, `resolveConfig()`, event types) is not built yet.
export { run } from './run.ts'
export type {
  BlobChoiceOptions,
  HtmlChoiceOptions,
  JUnitChoiceOptions,
  NormalizedJsonChoiceOptions,
  ProvinoChoiceOptions,
  ReporterChoice,
  RunOptions,
  RunResult,
} from './types.ts'
