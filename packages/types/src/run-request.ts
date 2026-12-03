import type { Diagnostic } from './dialect.ts'

/**
 * One file filter from a command line: a positional Jest pattern (`regex`, matched against the
 * path), a Vitest substring (`substring`), an exact path (`--runTestsByPath`, `path`), or a
 * `file.ts:12` form (`pathLine`, with `line`).
 * @public
 */
export interface FileFilter {
  /** How `value` is matched: as a regular expression, a substring, an exact path, or a path with a line. */
  readonly kind: 'regex' | 'substring' | 'path' | 'pathLine'
  /** The filter text. */
  readonly value: string
  /** The line, for a `pathLine` filter. */
  readonly line?: number
  /** A `substring` or `pathLine` filter's path part selects files without regard to case (the dialect says); the lines of a `pathLine` filter resolve its path case-sensitively. */
  readonly ignoreCase?: boolean
}

/**
 * What a command line asks a run to be. Each dialect's CLI parses its own flags into one of these
 * (Track 11 F5), and `provino` layers it over a project: a field that is absent leaves the
 * project's own setting. A flag that is also a config key (`bail`, `forceExit`,
 * `detectOpenHandles`) is not here: the dialect's config reader merges it into the project's
 * settings, and that is the one place a run reads it.
 *
 * A flag the dialect understands but the coordinator has no backend for yet (`--watch`,
 * `--coverage`, `--shard`) is not here: the parser reports it as an `error` diagnostic naming the
 * flag and the task that will build it, so nothing is silently ignored.
 * @public
 */
export interface RunRequest {
  /** What to do: run the tests, or print what would run (`--listTests`, `--showConfig`, `--clearCache`). */
  readonly mode: 'run' | 'list-files' | 'show-config' | 'clear-cache'
  /** `--listTests --json`: print a JSON array instead of one path per line. */
  readonly json: boolean
  /** The file filters from the command line. A file is kept when it matches any of them, but `path` filters override the rest: with one, only the files at those paths run. */
  readonly fileFilters: readonly FileFilter[]
  /** `-t`: a regular expression's source, matched against a test's full name. */
  readonly namePattern?: string
  /** `-w`, `--maxWorkers`: a count or a percentage of the cores. */
  readonly maxWorkers?: number | `${number}%`
  /** `-i`, `--runInBand`. */
  readonly inBand: boolean
  /** `--workerThreads`: workers are threads, not processes. */
  readonly workerThreads?: boolean
  /** `--ci` / `--no-ci`; absent when not given (the environment decides). */
  readonly ci?: boolean
  /** `-u`, `--updateSnapshot`: rewrite the snapshots that differ; absent when not given. */
  readonly update?: boolean
  /** `--passWithNoTests`; absent when not given (the project's setting stands). */
  readonly passWithNoTests?: boolean
  /** `--cache` / `--no-cache`; absent when not given. */
  readonly cache?: boolean
  /** `-c`, `--config`: a path, or a JSON text where the dialect accepts one. */
  readonly configPath?: string
  /**
   * `--color` / `--colors` and `--no-color`: colour the output on or off whatever the terminal and
   * the environment say; absent when not given (`FORCE_COLOR`, `NO_COLOR` and the terminal decide).
   */
  readonly color?: boolean
}

/**
 * A dialect's command line: its parser and the translation of what it parsed into a `RunRequest`.
 * `Argv` is the dialect's own parsed form (Jest's `argv`), which its config reader also takes.
 * @public
 */
export interface CliDialect<Argv = unknown> {
  /**
   * Parses the arguments after the command name. Bad input throws (the dialect's own error, with
   * the runner's message where the runner has one); a flag that is understood but unsupported, or
   * accepted but not applied, comes back as a diagnostic.
   */
  parse(args: readonly string[]): {
    readonly argv: Argv
    readonly diagnostics: readonly Diagnostic[]
  }
  /** Turns what `parse` returned into a `RunRequest`. */
  toRunRequest(argv: Argv): RunRequest
}
