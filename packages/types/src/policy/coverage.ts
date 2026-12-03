/**
 * The `coverage` slice, read by `@provino/coverage`. The provider and reporters are
 * chosen by the coordinator: see `OrchestratorPolicy.coverageProvider` and `coverageReporters`.
 * @public
 */
export interface CoveragePolicy {
  // research: track-08 L517
  /** Which glob threshold a file counts toward. Jest: `every-match`. Vitest: `all-files`. */
  readonly thresholdGrouping: 'every-match' | 'all-files'
  // research: track-08 L518
  /** Whether a glob threshold applies per file or to the glob's total. Jest: `per-file`. Vitest: `aggregate` (unless `perFile`). */
  readonly globThresholdScope: 'per-file' | 'aggregate'
  // research: track-08 L521
  /**
   * Whether files no test loaded are reported once an include list is configured
   * (`collectCoverageFrom` in Jest, `coverage.include` in Vitest). Jest: `true`. Vitest: `true`.
   */
  readonly includeUntestedByDefault: boolean
  // research: track-08 L520
  /** Report output directory. Jest: `coverage`. Vitest: `./coverage`. */
  readonly reportsDirectory: string
  // research: track-08 F10 B25 builds `ast`.
  /**
   * How a V8 `ScriptCoverage` becomes Istanbul data. `v8-to-istanbul` is the package Jest uses, with
   * its numbers; `ast` is the faster converter that walks the syntax tree. Jest:
   * `v8-to-istanbul`. Neutral: `v8-to-istanbul` too, the only converter until `ast` is built
   * (speed: `ast` is the faster one). Vitest: `ast`.
   */
  readonly v8Conversion: 'v8-to-istanbul' | 'ast'
  // research: track-08 F10
  /**
   * Whether V8 coverage counts calls (`callCount: true`) rather than only whether a range ran.
   * Jest: `true`. Neutral: `false` (it costs memory).
   */
  readonly v8HitCounts: boolean
  /**
   * What the code V8 counts keeps of a module's hashbang line (`#!...`). `kept`: its text stays
   * (as a comment), so V8's offsets are the file's own. `removed`: the text goes before the code
   * runs and the line's newline stays (Jest's ScriptTransformer `stripShebang`), so V8 counts a
   * module that starts with one at offsets that many characters earlier; Jest's v8 report then
   * reads them against the file as it is when the code has no source map, and against the text
   * without the line when it has one. Jest: `removed`. Neutral: `kept`.
   */
  readonly v8Hashbang: 'kept' | 'removed'
  // research: track-08 F9
  /** The global the Istanbul instrumenter counts into. Jest: `__coverage__`. */
  readonly istanbulVariable: string
  // research: track-08 F11
  /**
   * The words of a failed threshold. `{metric}` is a metric name, `{actual}` its percentage or
   * uncovered count, `{threshold}` the limit, `{name}` the group (`global`, a path or a glob) and
   * `{path}` the path or glob of a group with no data.
   * Jest: its three `Jest: …` lines.
   */
  readonly thresholdMessages: {
    /** A percentage below its minimum. */
    readonly belowMinimum: string
    /** An uncovered count above its maximum (a negative threshold). */
    readonly aboveMaximumUncovered: string
    /** A path or glob group that no file matched. */
    readonly notFound: string
  }
}
