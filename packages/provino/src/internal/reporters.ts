import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import type { ResolvedProject } from '@provino/config'
import {
  agentReporter,
  type ConsoleEntry,
  createStyle,
  DEFAULT_BLOB_DIR,
  defaultReporter,
  detectOutput,
  dotReporter,
  type EnvVars,
  type FailureTextBlock,
  githubActionsReporter,
  type HostTextReporterOptions,
  junitReporter,
  normalizedJsonReporter,
  type OutputEnvironment,
  type OutputStream,
  summaryReporter,
  type TextSink,
  verboseReporter,
} from '@provino/reporters'
import type { BlobReporter, BlobReporterOptions, BlobRun } from '@provino/reporters/blob'
import type { HtmlReporterOptions } from '@provino/reporters/html'
import type { LiveTerminal, ProvinoReporter } from '@provino/reporters/live'
import type { FileInfo, FileResult, Reporter, RunSummary, TextStyle } from '@provino/types'
import type {
  BlobChoiceOptions,
  HtmlChoiceOptions,
  ProvinoChoiceOptions,
  ReporterChoice,
} from '../types.ts'
import { pinnedSink, pinnedStream } from './live-terminal.ts'
import {
  BUILT_IN_REPORTERS,
  type BuiltInReporterName,
  DOCUMENT_REPORTERS,
  type DocumentReporterName,
  isBuiltInReporter,
  isDocumentReporter,
  renamedReporterMessage,
} from './reporter-names.ts'
import { UsageError } from './usage-error.ts'
import { packageVersion } from './version.ts'
import { hasViews, viewsNeedProvino, viewsOf } from './views.ts'

/**
 * What a command line or a config says about how text looks, whatever dialect it came from: Jest's
 * `--verbose`, `--silent`, `--expand`, `--noStackTrace` and `--colors`.
 * @internal
 */
export interface DisplayOptions {
  /**
   * `true`: list every test (`verbose` in place of `default`). `false`: Jest's `verbose: false`,
   * set on purpose, which also turns off the dialect's one-file listing. Unset: neither.
   */
  readonly verbose?: boolean
  /** Print none of the tests' console output (which also turns off the one-file listing). */
  readonly silent?: boolean
  /** `verbose` lists skipped and todo tests in declaration order. */
  readonly expand?: boolean
  /** Leave the stack frames out of the failure messages. */
  readonly noStackTrace?: boolean
  /** Colour on or off, whatever the environment says. */
  readonly color?: boolean
  /** `false`: the `provino` reporter draws plain symbols, not emoji (`--no-emoji`). */
  readonly emoji?: false
}

/**
 * What a dialect adds to the text reporters: its own failure text, and the summary as a reporter
 * of its own after the others (Jest's `SummaryReporter`).
 * @internal
 */
export interface TextExtras {
  /** `default`, `verbose` and `agent` print no summary: a `summary` reporter does. */
  readonly separateSummary?: true
  /** Text printed in place of Provino's failure blocks for a failed file, one block per test. */
  readonly failureText?: (file: FileResult) => readonly FailureTextBlock[] | undefined
  /** What goes under a console entry in place of its `at` line (Jest's `formatStackTrace`). */
  readonly consoleTrace?: (file: FileInfo, entry: ConsoleEntry) => string
  /** Lines under a file's output (Jest's per-file snapshot lines). */
  readonly fileNotes?: (file: FileResult, style: TextStyle) => readonly string[] | undefined
  /** The `summary` reporter's: reprint the failures when more suites than this ran. */
  readonly failureSummaryThreshold?: number
  readonly snapshotSummary?: (
    summary: RunSummary,
    style: TextStyle,
  ) => readonly string[] | undefined
  readonly closingLine?: (summary: RunSummary, style: TextStyle) => string | undefined
  /** The totals always have a `Snapshots:` line. */
  readonly snapshotsAlways?: true
  /** Jest's `--showSeed`: the summary has a `Seed:` line with this seed. */
  readonly seed?: number
  /**
   * How the run's command line asks to update snapshots (`re-run jest with \`-u\``): the `provino`
   * reporter's end card shows it when snapshots failed or are obsolete. Default: `provino run`'s.
   */
  readonly updateCommand?: string
}

/**
 * What the built-in reporters are made from.
 * @internal
 */
export interface ReporterContext {
  readonly project: ResolvedProject
  /** `outputFile` is relative to this. */
  readonly cwd: string
  readonly stdout: TextSink
  readonly stderr: NodeJS.WritableStream
  /** What the run reads for the terminal, CI, an agent and colour: resolved by the caller. */
  readonly env: EnvVars
  readonly display?: DisplayOptions
  readonly text?: TextExtras
  /**
   * `--tree` and `--map`: views of the `provino` reporter. They choose it when no reporter is
   * named, go to it among the ones that are, and are a usage error when it is not among them.
   */
  readonly views?: ProvinoChoiceOptions
  /** A watch run: a run that names no reporter never gets `provino` (D142). */
  readonly watch?: true
  /**
   * How many files the run will run, asked only when the answer decides the reporter (Jest's
   * single-file rule, `selectsProvino`).
   */
  readonly fileCount?: () => Promise<number>
  /** The `blob` reporter's: where it writes when it names no directory, and whether the run collects coverage. */
  readonly blob?: { readonly dir?: string; readonly coverage: boolean }
  /** The run plays blob reports (`--merge-reports`): a `blob` reporter beside it is refused. */
  readonly merging?: boolean
}

/** Makes the `html` reporter: `htmlReporter` of `@provino/reporters/html`, which `reportersFor` loads when it is chosen. */
type MakeHtml = (options: HtmlReporterOptions) => Reporter

/** Makes the `blob` reporter, with the run's identity already read: `reportersFor` loads it when `blob` is chosen. */
type MakeBlob = (options: Pick<BlobReporterOptions, 'outputDir'>) => BlobReporter

/** What a reporter is built from: the run's context, and the `html` and `blob` factories when chosen. */
interface BuildContext extends ReporterContext {
  readonly makeHtml?: MakeHtml
  readonly makeBlob?: MakeBlob
}

/**
 * The reporters of a run, and the live terminal when the `provino` reporter draws on one: the
 * process hooks (`exit`, `resize`) and the sink the run's own stderr text goes through, so it
 * prints above the footer.
 * @internal
 */
export interface ReporterSet {
  readonly reporters: Reporter[]
  /** The `blob` reporter, when one is chosen: the run keeps its raw coverage takes in it. */
  readonly blob?: BlobReporter
  readonly terminal?: LiveTerminal
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isReporter(value: unknown): value is Reporter {
  return isRecord(value) && typeof value.name === 'string'
}

/** The options of the `name` reporter: an object, or none (an empty one). */
function recordOptions(name: string, options: unknown): Readonly<Record<string, unknown>> {
  if (options === undefined) return {}
  if (!isRecord(options)) {
    throw new UsageError(`the options of the ${name} reporter must be an object`)
  }
  return options
}

function describeChoice(choice: unknown): string {
  return typeof choice === 'string' ? JSON.stringify(choice) : typeof choice
}

/** An optional string option; anything else is a usage error naming the option. */
function optionalString(
  reporter: string,
  options: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined {
  const value = options[key]
  if (value === undefined || typeof value === 'string') return value
  throw new UsageError(`the "${key}" option of the ${reporter} reporter must be a string`)
}

/** A reporter, and what `reportersFor` needs to know about it to order and check the set. */
interface Built {
  readonly reporter: Reporter
  /** A document reporter (`DOCUMENT_REPORTERS`): where it writes. Other reporters write none. */
  readonly writes?: 'stdout' | 'file'
  /** The same reporter, when it is the `blob` one: the run hands it its coverage takes. */
  readonly blob?: BlobReporter
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** The stream as the reporters' detection reads it: whether it is a terminal, and how wide. */
function outputStreamOf(stream: object): OutputStream {
  const isTTY: unknown = Reflect.get(stream, 'isTTY')
  const columns: unknown = Reflect.get(stream, 'columns')
  return {
    ...(typeof isTTY === 'boolean' ? { isTTY } : {}),
    ...(typeof columns === 'number' ? { columns } : {}),
  }
}

/**
 * The colours for text written outside a reporter (`--collectTests`' tree): on when `detectOutput`
 * says the output is coloured, from the same stream and environment the reporters read.
 * @internal
 */
export function styleFor(context: {
  readonly env: EnvVars
  /** The stream whose terminal decides the colour: Jest's chalk reads stdout's. */
  readonly stream: object
  readonly ci: boolean
  readonly color?: boolean | undefined
}): TextStyle {
  return styleOf(outputFor({ ...context, stderr: context.stream }))
}

/**
 * The colours for an output decision already made, so a caller that needs `colour` and `live` too
 * decides once.
 * @internal
 */
export function styleOf(output: OutputEnvironment): TextStyle {
  return createStyle(output.color)
}

/**
 * What the run's output looks like to the reporters (a terminal, CI, an agent, colour): the one
 * `detectOutput` answer from the stream and environment.
 * @internal
 */
export function outputFor(context: {
  readonly env: EnvVars
  readonly stderr: object
  readonly ci: boolean
  readonly color?: boolean | undefined
}): OutputEnvironment {
  return detectOutput({
    env: context.env,
    stream: outputStreamOf(context.stderr),
    ci: context.ci,
    ...(context.color === undefined ? {} : { color: context.color }),
  })
}

/** Where a document reporter's `outputFile` is, checked now so a path that can never be written doesn't cost a whole run. */
function documentPath(
  reporter: string,
  context: ReporterContext,
  options: Readonly<Record<string, unknown>>,
): string | undefined {
  const outputFile = optionalString(reporter, options, 'outputFile')
  if (outputFile === '') {
    throw new UsageError(`the "outputFile" option of the ${reporter} reporter is empty`)
  }
  const path = outputFile === undefined ? undefined : resolve(context.cwd, outputFile)
  if (path !== undefined && isDirectory(path)) {
    throw new UsageError(
      `the outputFile "${outputFile}" of the ${reporter} reporter is a directory`,
    )
  }
  return path
}

/** The names `builtIn` builds: every built-in that is neither a document nor Provino's own. */
type TextReporterName = Exclude<BuiltInReporterName, DocumentReporterName | 'provino' | 'blob'>

/**
 * One reporter choice, checked once: what `reportersFor` builds it from. Every option rule (the
 * names, the tuples, `provino`'s views) lives in `parseReporterChoice`.
 * @internal
 */
export type ParsedChoice =
  | { readonly kind: 'text'; readonly name: TextReporterName }
  | { readonly kind: 'document'; readonly name: DocumentReporterName; readonly options: unknown }
  | { readonly kind: 'provino'; readonly options: ProvinoChoiceOptions }
  | { readonly kind: 'blob'; readonly options: BlobChoiceOptions }
  | { readonly kind: 'object'; readonly reporter: Reporter }

/**
 * The options of a `provino` reporter choice, checked: the views `tree` and `map` (each `true`, or
 * left out), nothing else.
 */
function provinoOptions(options: unknown): ProvinoChoiceOptions {
  let tree = false
  let map = false
  for (const [key, value] of Object.entries(recordOptions('provino', options))) {
    if (key !== 'tree' && key !== 'map') {
      throw new UsageError(`the provino reporter has no "${key}" option (it takes tree and map)`)
    }
    if (value === undefined) continue
    if (value !== true) {
      throw new UsageError(`the "${key}" option of the provino reporter must be true`)
    }
    if (key === 'tree') tree = true
    else map = true
  }
  return viewsOf(tree, map)
}

/**
 * The options of an `html` reporter choice, checked: `outputFile` (a string) and nothing else.
 */
function htmlOptions(options: unknown): Readonly<Record<string, unknown>> {
  const given = recordOptions('html', options)
  for (const key of Object.keys(given)) {
    if (key !== 'outputFile') {
      throw new UsageError(`the html reporter has no "${key}" option (it takes outputFile)`)
    }
  }
  optionalString('html', given, 'outputFile')
  return given
}

/** The options of a `blob` reporter choice, checked: `outputDir` (a non-empty string) and nothing else. */
function blobOptions(options: unknown): BlobChoiceOptions {
  const given = recordOptions('blob', options)
  for (const key of Object.keys(given)) {
    if (key !== 'outputDir') {
      throw new UsageError(`the blob reporter has no "${key}" option (it takes outputDir)`)
    }
  }
  const outputDir = optionalString('blob', given, 'outputDir')
  if (outputDir === '') throw new UsageError('the "outputDir" option of the blob reporter is empty')
  return outputDir === undefined ? {} : { outputDir }
}

/**
 * Checks one reporter choice and says what it is: a built-in by name, a document reporter with its
 * options, `html` with its `outputFile`, `provino` with its options, or a reporter object. Anything
 * else is a `UsageError`.
 * @internal
 */
export function parseReporterChoice(choice: unknown): ParsedChoice {
  if (typeof choice === 'string' && isBuiltInReporter(choice)) {
    if (choice === 'provino') return { kind: 'provino', options: {} }
    if (choice === 'blob') return { kind: 'blob', options: {} }
    if (isDocumentReporter(choice)) return { kind: 'document', name: choice, options: undefined }
    // What is left of the built-in names after the three cases above.
    const name: TextReporterName = choice
    return { kind: 'text', name }
  }
  if (Array.isArray(choice)) {
    const [name, options, ...rest]: unknown[] = choice
    if (rest.length === 0 && name === 'provino') {
      return { kind: 'provino', options: provinoOptions(options) }
    }
    if (rest.length === 0 && name === 'blob') return { kind: 'blob', options: blobOptions(options) }
    if (rest.length === 0 && typeof name === 'string' && isDocumentReporter(name)) {
      return { kind: 'document', name, options: name === 'html' ? htmlOptions(options) : options }
    }
  } else if (isReporter(choice)) {
    return { kind: 'object', reporter: choice }
  }
  throw new UsageError(
    renamedReporterMessage(Array.isArray(choice) ? choice[0] : choice) ??
      `unknown reporter ${describeChoice(choice)}; use ${BUILT_IN_REPORTERS.map((name) => JSON.stringify(name)).join(', ')}, ["normalized-json", { outputFile }], ["junit", { outputFile }], ["html", { outputFile }], ["blob", { outputDir }], ["provino", {}] or a reporter object`,
  )
}

/**
 * The `ReporterChoice` a dialect's host step names (`provino jest`'s `reporters: ['provino']`),
 * checked by the one parser.
 * @internal
 */
export function hostReporterChoice(
  name: string,
  options: Readonly<Record<string, unknown>>,
): ReporterChoice {
  const parsed = parseReporterChoice([name, options])
  if (parsed.kind === 'provino') {
    return Object.keys(parsed.options).length === 0 ? 'provino' : ['provino', parsed.options]
  }
  if (parsed.kind === 'document' && parsed.name === 'html') {
    // Checked by `htmlOptions`: `outputFile` (a string) is all it can hold.
    const given = parsed.options as HtmlChoiceOptions
    return Object.keys(given).length === 0 ? 'html' : ['html', given]
  }
  if (parsed.kind === 'blob') {
    return Object.keys(parsed.options).length === 0 ? 'blob' : ['blob', parsed.options]
  }
  throw new UsageError(`unknown host reporter "${name}"`)
}

/** The reporter `name` names, writing its document where `options` say: `{ outputFile }`, or where it writes without one. */
function documentReporter(
  name: DocumentReporterName,
  context: BuildContext,
  options: unknown,
): Built {
  const given = recordOptions(name, options)
  const path = documentPath(name, context, given)
  const { project } = context
  if (name === 'html') {
    const { makeHtml } = context
    if (makeHtml === undefined) throw new Error('the html reporter is loaded by reportersFor')
    const seed = context.text?.seed
    return {
      reporter: makeHtml({
        outputFile: path ?? resolve(project.rootDir, DOCUMENT_REPORTERS.html),
        ...(seed === undefined ? {} : { seed }),
      }),
      writes: 'file',
    }
  }
  // The stdout's own `write`, taken now: while a live footer routes the process's other stdout
  // writes above it, the document still goes where it was asked to.
  const target = path === undefined ? { stream: pinnedSink(context.stdout) } : { outputFile: path }
  const writes = path === undefined ? 'stdout' : 'file'
  if (name === 'junit') {
    const title = optionalString(name, given, 'name')
    return {
      reporter: junitReporter({
        report: project.policy.report,
        ...target,
        ...(title === undefined ? {} : { name: title }),
      }),
      writes,
    }
  }
  return {
    reporter: normalizedJsonReporter({
      ...target,
      suite: optionalString(name, given, 'suite') ?? basename(project.rootDir),
      runner: `provino:${project.dialect?.name ?? 'neutral'}`,
      // Read here, as only this reporter needs it.
      runnerVersion: packageVersion(),
      // The run's own answer, so `env.ci` in the file is what the run used.
      ci: project.config.ci,
      // The policy that decides the exit code, so the file's `success` agrees with it.
      unhandledErrors: project.policy.orchestrator.unhandledErrors,
    }),
    writes,
  }
}

/**
 * Where the text reporters write and what they are told of the terminal: stderr as detected, or,
 * beside a live `provino` reporter, its `passthrough` with no live block, so one region redraws.
 */
interface TextTarget {
  readonly stream: TextSink
  readonly output: OutputEnvironment
}

/** The text reporters' options: where the run is shown, in what colour, and what it leaves out. */
function textOptions(context: ReporterContext, target: TextTarget): HostTextReporterOptions {
  const { display } = context
  const { output } = target
  return {
    stream: target.stream,
    report: context.project.policy.report,
    color: output.color,
    live: output.live,
    columns: output.columns,
    ...(display?.silent === true ? { silent: true } : {}),
    ...(display?.noStackTrace === true ? { noStackTrace: true } : {}),
    ...(display?.expand === true ? { expand: true } : {}),
    ...(display?.verbose === false ? { verbose: false as const } : {}),
    ...(display?.verbose === true ? { verboseRun: true as const } : {}),
    ...(context.text?.separateSummary === true ? { summary: false as const } : {}),
    ...(context.text?.consoleTrace === undefined
      ? {}
      : { consoleTrace: context.text.consoleTrace }),
    ...(context.text?.fileNotes === undefined ? {} : { fileNotes: context.text.fileNotes }),
    ...(context.text?.failureText === undefined ? {} : { failureText: context.text.failureText }),
    ...(context.text?.failureSummaryThreshold === undefined
      ? {}
      : { failureSummaryThreshold: context.text.failureSummaryThreshold }),
    ...(context.text?.snapshotSummary === undefined
      ? {}
      : { snapshotSummary: context.text.snapshotSummary }),
    ...(context.text?.closingLine === undefined ? {} : { closingLine: context.text.closingLine }),
    ...(context.text?.snapshotsAlways === true ? { snapshotsAlways: true as const } : {}),
    ...(context.text?.seed === undefined ? {} : { seed: context.text.seed }),
  }
}

function text(reporter: Reporter): Built {
  return { reporter }
}

/** A built-in text reporter by name. No `default` arm: a name the list gains without one here fails to compile. */
function builtIn(name: TextReporterName, context: ReporterContext, target: TextTarget): Built {
  switch (name) {
    case 'default':
      return text(defaultReporter(textOptions(context, target)))
    case 'verbose':
      return text(verboseReporter(textOptions(context, target)))
    case 'dot':
      return text(dotReporter(textOptions(context, target)))
    case 'agent':
      return text(agentReporter(textOptions(context, target)))
    case 'summary':
      return text(summaryReporter(textOptions(context, target)))
    case 'github-actions': {
      const workspace = context.env.GITHUB_WORKSPACE
      return text(
        githubActionsReporter({
          stream: target.stream,
          report: context.project.policy.report,
          ...(workspace === undefined || workspace === '' ? {} : { workspace }),
        }),
      )
    }
  }
}

/** The `blob` reporter: in its own `outputDir`, else the run's `blobDir`, else `blob-report`, from `cwd`. */
function blobFor(options: BlobChoiceOptions, context: BuildContext): Built {
  if (context.makeBlob === undefined) throw new Error('the blob reporter is loaded by reportersFor')
  const reporter = context.makeBlob({
    outputDir: resolve(context.cwd, options.outputDir ?? context.blob?.dir ?? DEFAULT_BLOB_DIR),
  })
  return { reporter, writes: 'file', blob: reporter }
}

/** The commit `dir` is checked out at, or `undefined` outside a git checkout (or without git). */
function gitCommit(dir: string): Promise<string | undefined> {
  return new Promise((done) => {
    execFile('git', ['rev-parse', 'HEAD'], { cwd: dir }, (error, stdout) => {
      const commit = stdout.trim()
      done(error === null && commit !== '' ? commit : undefined)
    })
  })
}

/**
 * What ties a run's shards together, recorded in its blob: the commit of the project's checkout
 * and, when the environment gives one, `PROVINO_BLOB_RUN_ID` (CI's run id, say). The whole run's
 * file list is the orchestrator's `RunInfo.shard.listHash`.
 */
async function blobRunOf(context: ReporterContext): Promise<BlobRun> {
  const commit = await gitCommit(context.project.rootDir)
  const id = context.env.PROVINO_BLOB_RUN_ID?.trim()
  return {
    ...(commit === undefined ? {} : { commit }),
    ...(id === undefined || id === '' ? {} : { id }),
  }
}

/** Builds a checked choice; `provino` is built by `reportersFor` itself. */
function reporterFor(choice: ParsedChoice, context: BuildContext, target: TextTarget): Built {
  switch (choice.kind) {
    case 'text':
      return builtIn(choice.name, context, target)
    case 'document':
      return documentReporter(choice.name, context, choice.options)
    case 'object':
      return text(choice.reporter)
    case 'blob':
      return blobFor(choice.options, context)
    case 'provino':
      throw new Error('the provino reporter is built by reportersFor')
  }
}

/**
 * How `--update` is asked for on `provino run` (the end card's hint); a dialect's command line
 * gives its own words in `TextExtras.updateCommand`.
 */
const RUN_UPDATE_COMMAND = 're-run with `-u`'

/**
 * The `provino` reporter (B26), loaded by dynamic import only now that it is chosen, so a run
 * without it loads none of its code (performance rule 5, speed). Its glyphs and hyperlinks are
 * decided from the run's environment, once. It writes with stderr's own methods, taken now, so the
 * live region can route the process's other writes through it (`hookTerminal`).
 */
async function provinoFor(
  context: ReporterContext,
  output: OutputEnvironment,
  views: ProvinoChoiceOptions,
): Promise<ProvinoReporter> {
  const live = await import('@provino/reporters/live')
  const { display, env } = context
  const set = live.detectGlyphs({
    env,
    platform: process.platform,
    ...(display?.emoji === false ? { emoji: false } : {}),
  })
  return live.provinoReporter({
    stream: pinnedStream(context.stderr),
    live: output.live,
    color: output.color,
    columns: output.columns,
    glyphs: live.GLYPHS[set],
    hyperlinks: live.detectHyperlinks({ env, tty: output.tty, ci: context.project.config.ci }),
    cwd: context.cwd,
    snapshotHint: context.text?.updateCommand ?? RUN_UPDATE_COMMAND,
    ...(context.text?.seed === undefined ? {} : { seed: context.text.seed }),
    ...(display?.silent === true ? { silent: true } : {}),
    ...(display?.noStackTrace === true ? { noStackTrace: true } : {}),
    ...(hasViews(views) ? { views } : {}),
  })
}

/**
 * Whether a run lists each test of its one file (Jest's single-file rule, `runJest`): the
 * policy's `report.listTestsForSingleFile`, exactly one file, not `--silent`, and `verbose` not
 * turned off on purpose.
 * @internal
 */
export function listsSingleFile(input: {
  readonly listTestsForSingleFile: boolean
  readonly files: number
  readonly silent: boolean
  readonly verboseOff: boolean
}): boolean {
  return input.listTestsForSingleFile && input.files === 1 && !input.silent && !input.verboseOff
}

/**
 * The one rule for when a run that names no reporter gets the `provino` reporter (D135): an
 * interactive terminal (`detectOutput`'s `live`), not watch mode (D142), not verbose (D143: the
 * config's `verbose`, a project's, `--verbose`), and not a run that lists its one file's tests (Jest's
 * single-file rule, the same listing `verbose` gives). `provino run` (`implicitChoices`) and
 * `provino jest` (`setUpJestReporters`) both ask it. `files` is asked only when the rest holds, so a
 * run that can't get `provino` counts nothing.
 * @internal
 */
export async function selectsProvino(input: {
  readonly live: boolean
  readonly watch: boolean
  readonly verbose: boolean
  readonly singleFile: {
    readonly listTestsForSingleFile: boolean
    readonly silent: boolean
    readonly verboseOff: boolean
    /** The files the run will run; `undefined` when the caller can't tell before the run. */
    readonly files: (() => Promise<number>) | undefined
  }
}): Promise<boolean> {
  if (!input.live || input.watch || input.verbose) return false
  const { singleFile } = input
  if (!singleFile.listTestsForSingleFile || singleFile.files === undefined) return true
  const files = await singleFile.files()
  return !listsSingleFile({ ...singleFile, files })
}

/**
 * The reporters of a run when none are named: the policy's `report.defaultReporters`, with
 * `default` replaced by `provino` when `selectsProvino` says so (D135) or views ask for it
 * (`--tree`, `--map`: an explicit ask, wherever the run is), else by `agent` when an agent runs the
 * process (and by `verbose` under `--verbose`), and `github-actions` added on GitHub Actions (not
 * beside a `provino` the terminal chose: a live terminal is not CI; beside one the views chose it
 * is, so a run's annotations are not lost).
 */
async function implicitChoices(
  context: ReporterContext,
  output: OutputEnvironment,
): Promise<readonly unknown[]> {
  const { display } = context
  const asked = hasViews(context.views ?? {})
  const provino =
    asked ||
    (await selectsProvino({
      live: output.live,
      watch: context.watch === true,
      verbose: display?.verbose === true,
      singleFile: {
        listTestsForSingleFile: context.project.policy.report.listTestsForSingleFile,
        silent: display?.silent === true,
        verboseOff: display?.verbose === false,
        files: context.fileCount,
      },
    }))
  if (provino) {
    const chosen = context.project.policy.report.defaultReporters.map((name) =>
      name === 'default' ? 'provino' : name,
    )
    return asked && output.githubActions && !chosen.includes('github-actions')
      ? [...chosen, 'github-actions']
      : chosen
  }
  const named = context.project.policy.report.defaultReporters.map((name) => {
    if (name !== 'default') return name
    if (output.agent !== undefined) return 'agent'
    return display?.verbose === true ? 'verbose' : name
  })
  return output.githubActions && !named.includes('github-actions')
    ? [...named, 'github-actions']
    : named
}

/** Loads `@provino/reporters/blob` and reads the run's identity: what makes a `blob` reporter. */
async function blobMaker(context: ReporterContext): Promise<MakeBlob> {
  const [{ blobReporter }, run] = await Promise.all([
    import('@provino/reporters/blob'),
    blobRunOf(context),
  ])
  return ({ outputDir }) =>
    blobReporter({
      ...(outputDir === undefined ? {} : { outputDir }),
      version: packageVersion(),
      coverage: context.blob?.coverage === true,
      run,
    })
}

/**
 * The reporters for a run: `choices`, else the policy's `report.defaultReporters` (each a
 * built-in name) as the environment reshapes them (`implicitChoices`). Each choice is checked
 * once (`parseReporterChoice`); one that is none of the built-ins, an options tuple or a reporter
 * object is a `UsageError`. With a `provino` reporter on a live terminal, the other text reporters
 * write through its `passthrough` with no live block of their own, and its `LiveTerminal` comes
 * back for the caller's process hooks. A throw after the reporter exists restores its terminal.
 * @internal
 */
export async function reportersFor(
  choices: readonly unknown[] | undefined,
  context: ReporterContext,
): Promise<ReporterSet> {
  if (choices !== undefined && !Array.isArray(choices)) {
    throw new UsageError('the reporters option must be an array')
  }
  const output = outputFor({
    env: context.env,
    stderr: context.stderr,
    ci: context.project.config.ci,
    color: context.display?.color,
  })
  const parsed = (choices ?? (await implicitChoices(context, output))).map(parseReporterChoice)
  const blobs = parsed.filter((choice) => choice.kind === 'blob').length
  if (blobs > 1) throw new UsageError('the blob reporter is named more than once')
  if (blobs > 0 && context.merging === true) {
    throw new UsageError('--merge-reports plays blob reports: it can not also write one (blob)')
  }
  const provinoAt = parsed.flatMap((choice, index) => (choice.kind === 'provino' ? [index] : []))
  if (provinoAt.length > 1) throw new UsageError('the provino reporter is named more than once')
  const at = provinoAt[0]
  const chosen = at === undefined ? undefined : parsed[at]
  const views = context.views ?? {}
  // The views are the options of the one `provino` choice, from wherever it came: merged here, once.
  if (hasViews(views) && chosen?.kind !== 'provino') throw viewsNeedProvino(views)
  const provino =
    chosen?.kind === 'provino'
      ? await provinoFor(context, output, { ...chosen.options, ...views })
      : undefined
  try {
    // The page's code is loaded by dynamic import only when `html` is chosen, as `provino`'s is.
    const makeHtml = parsed.some((choice) => choice.kind === 'document' && choice.name === 'html')
      ? (await import('@provino/reporters/html')).htmlReporter
      : undefined
    // So is the blob reporter's, with what ties the run's shards together read once.
    const makeBlob: MakeBlob | undefined = blobs === 0 ? undefined : await blobMaker(context)
    // `summary` beside a text reporter prints the totals, once, at the end: theirs are left off.
    const summaryNamed = parsed.some(
      (choice) => choice.kind === 'text' && choice.name === 'summary',
    )
    const building: BuildContext = {
      ...context,
      ...(summaryNamed ? { text: { ...context.text, separateSummary: true as const } } : {}),
      ...(makeHtml === undefined ? {} : { makeHtml }),
      ...(makeBlob === undefined ? {} : { makeBlob }),
    }
    const drawing = provino !== undefined && output.live
    const target: TextTarget = drawing
      ? { stream: provino.terminal.passthrough, output: { ...output, live: false } }
      : { stream: context.stderr, output }
    const built = parsed.map((choice, index) =>
      index === at && provino !== undefined ? text(provino) : reporterFor(choice, building, target),
    )
    if (built.filter((entry) => entry.writes === 'stdout').length > 1) {
      throw new UsageError(
        'two reporters would both write to stdout; give each an outputFile (normalized-json and junit write there without one)',
      )
    }
    // Last, so it sees every other reporter's failure (the bus tells the reporters after a failing
    // one about it before they get the same event) before it writes its document.
    // `summary`, when named, is the very last of all: the totals follow every failure listing.
    const summaryEntries = new Set(
      parsed.flatMap((choice, index) =>
        choice.kind === 'text' && choice.name === 'summary' ? [built[index]] : [],
      ),
    )
    const rank = (entry: Built) =>
      summaryEntries.has(entry) ? 2 : Number(entry.writes !== undefined)
    const reporters = built.toSorted((a, b) => rank(a) - rank(b)).map((entry) => entry.reporter)
    const blob = built.find((entry) => entry.blob !== undefined)?.blob
    return {
      reporters,
      ...(blob === undefined ? {} : { blob }),
      ...(drawing ? { terminal: provino.terminal } : {}),
    }
  } catch (error) {
    // Nothing is drawn before `run:start`, but the terminal is the reporter's from here on.
    provino?.terminal.restore()
    throw error
  }
}
