import type { Dialect, PoolKind, Reporter, RunSummary } from '@provino/types'

/**
 * The options the `normalized-json` reporter takes through `run()`.
 * @public
 */
export interface NormalizedJsonChoiceOptions {
  /** Where the JSON goes, relative to `cwd`; its directory is created. Default: `stdout`. */
  readonly outputFile?: string
  /** The corpus id, `NormalizedRun.suite`. Default: the project root's directory name. */
  readonly suite?: string
}

/**
 * The options the `junit` reporter takes through `run()`.
 * @public
 */
export interface JUnitChoiceOptions {
  /** Where the XML goes, relative to `cwd`; its directory is created. Default: `stdout`. */
  readonly outputFile?: string
  /** The `name` of `<testsuites>`. Default: `provino`. */
  readonly name?: string
}

/**
 * The options the `provino` reporter takes through `run()`: the views it prints beside its live
 * output (`--tree`: the files folder by folder, a file that passed one row and a file with a
 * failure opened down to its failed tests, before the end card; `--map`: one cell per file, a row
 * per folder, after it). The one shape of the reporter's `views`.
 * @public
 */
export interface ProvinoChoiceOptions {
  /** Print the files folder by folder, before the end card. */
  readonly tree?: true
  /** Print one cell per file, a row per folder, after the end card. */
  readonly map?: true
}

/**
 * The options the `html` reporter takes through `run()`.
 * @public
 */
export interface HtmlChoiceOptions {
  /**
   * Where the page goes, relative to `cwd`; its directory is created. Default:
   * `provino-report.html` in the project root. The page is never written to stdout.
   */
  readonly outputFile?: string
}

/**
 * The options the `blob` reporter takes through `run()`.
 * @public
 */
export interface BlobChoiceOptions {
  /**
   * The directory the run's blob report goes in, relative to `cwd` (created). Default:
   * `blob-report`. A run writes one file, `blob.jsonl`, or `blob-<i>-of-<n>.jsonl` for a shard.
   */
  readonly outputDir?: string
}

/**
 * One reporter for `run()`: a built-in by name, `normalized-json` or `junit` with options, or a
 * reporter object (`defineReporter` from `provino/reporters`).
 *
 * - `default`, `verbose`, `dot`, `agent`: text on `stderr`.
 * - `normalized-json`: the `NormalizedRun` document, on `stdout` or in `outputFile`. There is no
 *   `json` reporter: the name is refused with a usage error that names this one.
 * - `junit`: JUnit XML, on `stdout` or in `outputFile`.
 * - `github-actions`: error annotations on `stderr`.
 * - `summary`: the totals alone, on `stderr`.
 * - `provino`: Provino's own output on `stderr`, live on a terminal (the default there).
 * - `blob`: the run's whole result in a file in `outputDir` (default `blob-report`), for
 *   `mergeReports` to play the shards of one run through the reporters later. A run that writes
 *   one reports no coverage and checks no threshold: the merge does.
 * - `html`: a static, self-contained HTML report (a test tree, a status map, time by folder and a
 *   per-worker timeline), written at the end of the run to `outputFile` or `provino-report.html`
 *   in the project root, never to `stdout`.
 * @public
 */
export type ReporterChoice =
  | 'default'
  | 'verbose'
  | 'dot'
  | 'agent'
  | 'github-actions'
  | 'summary'
  | 'normalized-json'
  | 'junit'
  | 'provino'
  | 'html'
  | 'blob'
  | readonly ['blob', BlobChoiceOptions]
  | readonly ['normalized-json', NormalizedJsonChoiceOptions]
  | readonly ['junit', JUnitChoiceOptions]
  | readonly ['provino', ProvinoChoiceOptions]
  | readonly ['html', HtmlChoiceOptions]
  | Reporter

/**
 * What `run()` takes.
 * @public
 */
export interface RunOptions {
  /** The config file, resolved against `cwd`. */
  readonly config: string
  /**
   * Dialect values a config may name with `dialect: '<name>'`, taking the place of the built-in
   * one of that name. A config has no key for this (D234), so Provino's own harness and bench
   * supply a modified dialect here. No promise: it may change or go in any release.
   * @internal
   */
  readonly dialects?: readonly Dialect[]
  /** Where relative paths (`config`, an `outputFile`) start. Default: `process.cwd()`. */
  readonly cwd?: string
  /** Default: one fewer than the machine's available parallelism, at least 1. */
  readonly maxWorkers?: number
  /** Default: the policy's `orchestrator.pool.default`. */
  readonly pool?: PoolKind
  /**
   * Default: on an interactive terminal (`stderr` is one, and the run is not CI, not an agent's and
   * not `TERM=dumb`), `provino`. Elsewhere the policy's `report.defaultReporters`, each a built-in
   * name; `agent` in place of `default` when an agent runs the process, and `github-actions` added
   * on GitHub Actions.
   */
  readonly reporters?: readonly ReporterChoice[]
  /** `false`: the `provino` reporter draws plain symbols, not emoji (`--no-emoji`). Default: emoji where the terminal draws them. */
  readonly emoji?: false
  /** Whether this is a CI run. Default: the `CI` environment variable is set, and not `false` or `0`. */
  readonly ci?: boolean
  /**
   * The environment the run reads: `CI`, the variables that say an agent runs it (`CLAUDECODE`,
   * `AI_AGENT`, ...), `GITHUB_ACTIONS`, `FORCE_COLOR`, `NO_COLOR` and `TERM`. They choose the
   * reporters when `reporters` names none (`agent` for an agent, `github-actions` beside the
   * default on GitHub Actions) and whether the `default` reporter colours its text and draws a live
   * block. Default: `process.env`.
   */
  readonly env?: Readonly<Record<string, string | undefined>>
  /**
   * A run that finds no test files passes, and so does a test file that declares no test (the
   * neutral policy fails one otherwise: `orchestrator.noTestsFile`). Default: the policy's
   * `orchestrator.passWithNoTests`.
   */
  readonly passWithNoTests?: boolean
  /**
   * Run only the test files whose path matches one of these regular expressions (the command
   * line's `provino run <pattern>…`; Jest's `testPathPatterns`). Each is tried case-insensitively on
   * the path from the project root and on the absolute path, and a leading `./` anchors it to the
   * start of the root-relative path. A file that any one matches runs. An invalid expression is a
   * usage error (exit 2). Default: every file the config finds.
   */
  readonly testPathPatterns?: readonly string[]
  /** Run only the tests whose full name matches this regular expression (`-t`). */
  readonly testNamePattern?: string
  /** Rewrite the snapshots that differ (`-u`). Default: write new ones, and none in a CI run. */
  readonly updateSnapshot?: boolean
  /**
   * Collect code coverage and write its reports (`--coverage`), whatever the config's
   * `coverage.enabled` says. Which files count, the provider, the reporters, the directory and the
   * thresholds are the config's `coverage` key. Not under watch: a watch run collects none.
   */
  readonly coverage?: boolean
  /**
   * Run no test: play the blob reports in this directory (written by the `blob` reporter, one per
   * shard of one run) through the chosen reporters, as the whole run's would be, and end with the
   * exit code one unsharded run would give. With coverage on, the shards' coverage is merged, its
   * reports written and its thresholds checked. A set that is not the shards of one run, or was
   * written by another Provino version, is a usage error (exit 2).
   */
  readonly mergeReports?: string
  /** Order the run by, and record it in, the results cache. Default `true`. */
  readonly cache?: boolean
  /**
   * Where the `normalized-json` and `junit` reporters write without an `outputFile`. Default:
   * `process.stdout`.
   */
  readonly stdout?: NodeJS.WritableStream
  /** Where the `default` reporter, usage errors and the workers' own stderr go. Default: `process.stderr`. */
  readonly stderr?: NodeJS.WritableStream
  /**
   * Aborting stops the run: no file starts, running ones are killed, and the exit code is 130
   * (143 when it is aborted with the reason `'SIGTERM'`, 129 for `'SIGHUP'`: the bin's own codes).
   */
  readonly signal?: AbortSignal
  /**
   * Aborting kills every worker at once, without waiting for one that is stopping slowly (the
   * second Ctrl+C), and aborts the run as `signal` does.
   */
  readonly forceSignal?: AbortSignal
  /**
   * End the run once this many tests have failed (`--bail`). When it is checked, after each file
   * or after each test, is the dialect's. Files still running are killed and not reported.
   */
  readonly bail?: number
  /**
   * Report what is still open after the last file, and where it was made (`--detectOpenHandles`).
   * It runs the files in this process (`pool: 'inline'`), and slows every timer and socket they
   * make.
   */
  readonly detectOpenHandles?: boolean
  /**
   * Replace a worker once it holds more than this many bytes of heap after a file (`0`: after
   * every file). A heap over the limit is collected once first, and the worker is replaced only if
   * it is still over, so garbage a file left behind does not cost a replacement. Default:
   * `max(512 MiB, 25% of the memory / maxWorkers)`; `Infinity` turns it off.
   */
  readonly workerMemoryLimit?: number
  /** Replace a worker after it has run this many files. Default: never. */
  readonly maxFilesPerWorker?: number
  /**
   * Kill a worker that runs one file for more than this many ms, and fail the file. Default:
   * none (a test's own timeout can't stop a synchronous loop).
   */
  readonly fileTimeoutMs?: number
  /**
   * Run only shard `index` of `count` of the test files (`--shard=2/5`, 1-based). With a timings
   * file (`provino.timings.json`, or `timingsFile`) the shards are contiguous runs of the
   * path-sorted files cut by predicted time; without one, the dialect's split (Jest's sha1 split
   * under the Jest dialect, path-sorted slices by count otherwise).
   */
  readonly shard?: { readonly index: number; readonly count: number }
  /** The timings file `shard` cuts by and `updateTimings` writes. Default: `provino.timings.json` in the project root. */
  readonly timingsFile?: string
  /**
   * After the run, write each file that ran, with its time, into the timings file
   * (`--update-timings`). Not together with `shard` (a usage error, exit 2): refresh the file on
   * an unsharded run.
   */
  readonly updateTimings?: boolean
}

/**
 * What the command line hands `run()` beside `RunOptions`: `--tree` and `--map`, the views of the
 * `provino` reporter. With no reporter named they choose `provino` in place of `default`, wherever
 * the run is (the environment still adds `github-actions`); with `provino` among `reporters` they
 * are its options; with other reporters named and not `provino` the run is a usage error. A
 * caller of `run()` names `['provino', { tree: true }]` in `reporters` instead.
 * @internal
 */
export interface CommandRunOptions extends RunOptions {
  readonly views?: ProvinoChoiceOptions
}

/**
 * How a run ended.
 * @public
 */
export interface RunResult {
  /** The process exit code the run calls for: 0, the policy's failure codes, 2 for bad input, 128 plus the signal's number when one ended it (130, 143, 129). */
  readonly exitCode: number
  /** `null` when the run never started: a usage or config error. */
  readonly summary: RunSummary | null
}
