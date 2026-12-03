// The names of the reporters `run()` and the command line can name, in a module that imports
// nothing: the usage text lists them, and the bin answers `--help` before it loads anything else.

/**
 * The reporters `run()` and the command line can name. A new one goes here, in `builtIn`'s switch
 * (which the compiler holds to this list) and in `ReporterChoice`.
 * @internal
 */
export const BUILT_IN_REPORTERS = [
  'default',
  'verbose',
  'dot',
  'agent',
  'normalized-json',
  'junit',
  'github-actions',
  'summary',
  'provino',
  'html',
  'blob',
] as const

/**
 * The reporters `provino` builds itself whatever the dialect (D141): a Jest config's `reporters` and
 * `--reporters` take these bare names as Provino's, not as modules to resolve. `provino` is the live
 * terminal output (B26); `html` is the static report (B26 Phase 5).
 * @internal
 */
export const HOST_REPORTERS = ['provino', 'html', 'blob'] as const

/**
 * A host reporter's name.
 * @internal
 */
export type HostReporterName = (typeof HOST_REPORTERS)[number]

/**
 * A built-in reporter's name.
 * @internal
 */
export type BuiltInReporterName = (typeof BUILT_IN_REPORTERS)[number]

/**
 * The reporters that write a document, each with where it writes when no `outputFile` says:
 * `null` is stdout, and a name is a file in the project's root (`html`, D146: its page is never
 * written to stdout). They go last, so each sees every other reporter's failure before it writes.
 * @internal
 */
export const DOCUMENT_REPORTERS = {
  'normalized-json': null,
  junit: null,
  html: 'provino-report.html',
} as const

/**
 * The name of a reporter that writes a document.
 * @internal
 */
export type DocumentReporterName = keyof typeof DOCUMENT_REPORTERS

/**
 * The refusal for the reporter name `json`, which `run()` and `provino run` once took (D235: it is
 * `normalized-json`; under `provino jest`, `--json` is Jest's own document); `undefined` for any
 * other name.
 * @internal
 */
export function renamedReporterMessage(name: unknown): string | undefined {
  return name === 'json'
    ? 'there is no "json" reporter: Provino\'s JSON document is the "normalized-json" reporter (under provino jest, --json is Jest\'s)'
    : undefined
}

/**
 * Whether `name` is a built-in reporter.
 * @internal
 */
export function isBuiltInReporter(name: string): name is BuiltInReporterName {
  return BUILT_IN_REPORTERS.some((known) => known === name)
}

/**
 * Whether `name` is one of `HOST_REPORTERS`.
 * @internal
 */
export function isHostReporter(name: string): name is HostReporterName {
  return HOST_REPORTERS.some((known) => known === name)
}

/**
 * Whether `name` is a reporter that writes a document.
 * @internal
 */
export function isDocumentReporter(name: string): name is DocumentReporterName {
  return Object.hasOwn(DOCUMENT_REPORTERS, name)
}
