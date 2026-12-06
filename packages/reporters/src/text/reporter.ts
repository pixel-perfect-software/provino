import type {
  FileInfo,
  FileResult,
  LazyEvaluation,
  Reporter,
  ReportPolicy,
  RunSummary,
  SerializedError,
  TaskId,
  TaskNode,
  TaskState,
  TestTask,
  TextStyle,
} from '@provino/types'
import { DEFAULT_COLUMNS } from '../environment.ts'
import {
  createCollector,
  type FileRecord,
  foldedSuiteOf,
  outcomeOf,
  recordRootOrder,
  skippedSuiteGroups,
} from '../internal/collect.ts'
import type { TextSink } from '../sink.ts'
import { createStyle } from '../style.ts'
import { type ConsoleEntry, consoleBlock, consoleEntries } from './console.ts'
import { createDots } from './dots.ts'
import {
  displayPath,
  failLine,
  failureBlock,
  lazyBlock,
  obsoleteBlock,
  openHandlesText,
  passLine,
  projectLabel,
  snapshotLine,
  summaryLines,
  type TestCounts,
  testTitle,
} from './format.ts'
import { createLiveOutput } from './live.ts'
import { verboseList } from './verbose.ts'

/**
 * Options for the text reporters (`default`, `verbose`, `agent`, `dot`): where the text goes and
 * how it looks.
 * @public
 */
export interface TextReporterOptions {
  /** Where the text goes, such as `process.stderr`. */
  readonly stream: TextSink
  /** ANSI colours. Default `false`. */
  readonly color?: boolean
  /**
   * Keep a block of the running files at the bottom of the output, redrawn as files start and
   * finish (a terminal, not CI, not an agent). Default `false`.
   */
  readonly live?: boolean
  /** The terminal's width in whole columns, for the live block and the dots' wrap, as `detectOutput` reports it. Default 80. */
  readonly columns?: number
  /** Print none of the tests' console output (Jest's `--silent`). */
  readonly silent?: boolean
  /** Leave the stack frames out of the failure messages (Jest's `--noStackTrace`). */
  readonly noStackTrace?: boolean
  /** `verbose`: list skipped and todo tests in declaration order, not after the others (Jest's `--expand`). */
  readonly expand?: boolean
}

/**
 * What the host that builds a text reporter adds to `TextReporterOptions` (`provino`'s
 * `reportersFor`, and a dialect's text through it): the `report` policy slice, and the dialect's
 * own text in place of Provino's where it has one. Not part of `provino/reporters`: a reporter
 * built there gets the neutral `report` slice and none of the rest.
 * @public
 */
export interface HostTextReporterOptions extends TextReporterOptions {
  /**
   * The `report` slice: the title separator, the failure bullet, and whether `default` lists every
   * test in a run of exactly one test file (`listTestsForSingleFile`, which `silent` and
   * `verbose: false` turn off, as Jest's `runJest` has it).
   */
  readonly report: ReportPolicy
  /**
   * A dialect's rendering of a console call's site, printed under the entry in place of the `at`
   * line (Jest's `formatStackTrace`, with the code frame of a `warn` or `error`).
   */
  readonly consoleTrace?: (file: FileInfo, entry: ConsoleEntry) => string
  /**
   * Jest's `verbose: false`, set on purpose (a `verbose` that is unset is not `false`): it turns
   * off the policy's `listTestsForSingleFile`. `verbose` itself is the `verbose` reporter's.
   */
  readonly verbose?: false
  /**
   * `false`: no run-end summary (the totals, the obsolete snapshots). The unhandled errors still
   * print. `summaryReporter` prints the summary alone, so a run can have both, as Jest has.
   */
  readonly summary?: false
  /**
   * Text printed in place of Provino's own failure blocks for a file that failed (`undefined`:
   * the blocks). A dialect that has its own failure text for a file passes it here, one block per
   * failed test so each test's lazy values (T6.10) can follow its own block. The text must contain
   * every unhandled error the file's record holds (those charged to the file, to one of its tasks,
   * or to one of its tests after it ended): the reporter counts them as shown and doesn't print
   * them again at the run's end.
   */
  readonly failureText?: (file: FileResult) => readonly FailureTextBlock[] | undefined
  /**
   * Lines printed under a file's header and failures (Jest's per-file snapshot lines); not part of
   * the failures the summary reprints.
   */
  readonly fileNotes?: (file: FileResult, style: TextStyle) => readonly string[] | undefined
  /** `summaryReporter`: reprint the failures at the end when more suites than this ran. Default 20. */
  readonly failureSummaryThreshold?: number
  /**
   * `summaryReporter`: the snapshot summary lines (`undefined`: the obsolete-snapshots block).
   */
  readonly snapshotSummary?: (
    summary: RunSummary,
    style: TextStyle,
  ) => readonly string[] | undefined
  /** `summaryReporter`: the line after the totals (Jest's `Ran all test suites.`); `undefined` for none. */
  readonly closingLine?: (summary: RunSummary, style: TextStyle) => string | undefined
  /** Jest's `--showSeed`: print `Seed:        <n>` before the totals. Absent: no seed line. */
  readonly seed?: number
  /** Print `Snapshots:   0 total` when no snapshot was checked, as Jest's summary always has the line. */
  readonly snapshotsAlways?: true
  /** `summaryReporter`: the run lists every test (`--verbose`), so no blank line comes before the totals. */
  readonly verboseRun?: true
}

/** What a text reporter prints about each file. */
export type TextMode = 'default' | 'verbose' | 'agent' | 'dot' | 'summary'

/** What a mode does, so the engine asks a trait and never the mode's name. */
interface Traits {
  /** A passing file prints nothing: only the failures, and the totals. */
  readonly quiet: boolean
  /** The running files may be a block that is redrawn (the dots' row is not something a redraw can leave alone). */
  readonly live: boolean
  /** A file's console output is printed. */
  readonly console: boolean
  /** Whether each file's tests are listed: always, in a run of one file when the policy says so, or never. */
  readonly list: 'always' | 'single-file' | 'never'
  /** One character per test as it ends, and the failed files after them. */
  readonly dots: boolean
  /** Whether a file is printed as it ends. `false`: only the run's end (the summary reporter). */
  readonly files: boolean
}

const TRAITS: Readonly<Record<TextMode, Traits>> = {
  default: {
    quiet: false,
    live: true,
    console: true,
    list: 'single-file',
    dots: false,
    files: true,
  },
  verbose: { quiet: false, live: true, console: true, list: 'always', dots: false, files: true },
  agent: { quiet: true, live: false, console: false, list: 'never', dots: false, files: true },
  dot: { quiet: true, live: false, console: false, list: 'never', dots: true, files: true },
  summary: { quiet: true, live: false, console: false, list: 'never', dots: false, files: false },
}

/** How an `error` event is labelled, by where it came from. */
const ERROR_LABELS = {
  coordinator: 'Run error',
  reporter: 'Reporter error',
  globalSetup: 'Global setup error',
} as const

/**
 * One block of a dialect's failure text for a file: a failed test's (`taskId`), or the file's own
 * errors. The blocks print joined by `\n`, so a dialect splits its text where it joined it.
 * @public
 */
export interface FailureTextBlock {
  readonly taskId?: TaskId
  readonly text: string
}

/** A test, or a suite with errors of its own, that failed. */
interface Failure {
  /** The test's id; a suite's failure has none. */
  readonly id?: TaskId
  readonly title: string
  readonly errors: readonly SerializedError[]
  /** The lazy values the test evaluated (a failed test with any). */
  readonly lazies?: readonly LazyEvaluation[]
}

/**
 * The text reporters: Jest-like text per file, then the totals. They keep their tallies in the
 * closure, so one reporter serves one run at a time and starts over at each `run:start`.
 *
 * - `default`: a `PASS` or `FAIL` line per file (none for a file whose every test is skipped), the
 *   file's console output under it, and for a failure each failed test's title with its errors.
 * - `verbose`: as `default`, with the file's tests listed under it, and the console output before
 *   the header, as Jest prints it live.
 * - `agent`: only the files that failed, and no console output: the failures and the totals.
 * - `dot`: one character per test as it ends (`.` passed, `F` failed, `-` skipped or todo), wrapped
 *   at the terminal's width; at the end the failed files, as `agent` prints them, and the totals.
 */
export function createTextReporter(mode: TextMode, options: HostTextReporterOptions): Reporter {
  const { stream, report } = options
  const traits = TRAITS[mode]
  const style = createStyle(options.color === true)
  const stackTrace = options.noStackTrace !== true
  const columns = options.columns ?? DEFAULT_COLUMNS
  const live = options.live === true && traits.live
  const out = createLiveOutput(stream, { live, columns, style })
  const dots = traits.dots ? createDots(stream, columns, style) : undefined
  // Each file's tests, results, console, tree and errors as its events come, until it ends.
  const { record, handlers, release } = createCollector({
    console: traits.console && options.silent !== true,
  })
  const { 'test:attempt-end': _attempts, ...collect } = handlers

  /** Whether each file's tests are listed (Jest's one-file rule, decided at `run:start` from the files it announces). */
  const lists = (files: number): boolean =>
    traits.list === 'always' ||
    (traits.list === 'single-file' &&
      report.listTestsForSingleFile &&
      options.silent !== true &&
      options.verbose !== false &&
      files === 1)
  let listing = lists(0)
  const files = zeroCounts()
  const tests = zeroCounts()
  /**
   * Whether a test sits below a suite its own modifier skipped under `report.skippedSuite:
   * 'one-result'`: such tests are tallied at `file:end`, from the collected tree (one skip a suite
   * none of whose tests ran, else each test as it ended).
   */
  const underSkippedSuite = (fileId: TaskId, test: TestTask | undefined): boolean =>
    report.skippedSuite === 'one-result' &&
    test !== undefined &&
    foldedSuiteOf(record.files.get(fileId)?.tasks ?? [], test) !== undefined
  /** How many files `run:start` announced; more than `files.total` when the run ended early (bail). */
  let queued = 0
  // Whether the last thing printed ended in a blank line, so the totals don't add a second.
  let atBlank = true
  /** The summary reporter's: each failed file's text, whether the last file failed, how many ended with errors of their own. */
  const failedTexts: string[] = []
  let lastFailed = false
  let runtimeErrors = 0
  /**
   * The unhandled errors a file's text showed (under the test they were charged to, or in the
   * dialect's failure text, which holds every error of the file): `run:end` doesn't print them again.
   */
  const shown = new WeakSet<SerializedError>()

  async function print(text: string): Promise<void> {
    atBlank = text.endsWith('\n')
    await out.print(text)
  }

  /** The tests and suites of the file that failed, each with its errors, in the order they ended. */
  function failuresOf(entry: FileRecord | undefined): Failure[] {
    if (entry === undefined) return []
    const failed: Failure[] = []
    for (const [id, result] of entry.results) {
      // A late error fails its test, so a test that passed can be here.
      if (result.state !== 'fail' && !entry.late.has(id)) continue
      const test = entry.tests.get(id)
      if (test === undefined) continue
      const outcome = outcomeOf(entry, test)
      if (outcome.failed) {
        failed.push({
          id,
          title: testTitle(report, test.fullName),
          errors: outcome.errors,
          ...(result.lazies === undefined ? {} : { lazies: result.lazies }),
        })
      }
    }
    for (const { task, errors } of entry.failedSuites) {
      const path = suitePath(entry.tasks, task) ?? [task.name]
      failed.push({ title: testTitle(report, path), errors })
    }
    return failed
  }

  function markShown(errors: readonly SerializedError[]): void {
    for (const error of errors) shown.add(error)
  }

  /** What a file prints, or `undefined` for none (a skipped file; a passing one under `agent`). */
  function traceOf(file: FileInfo): { trace?: (entry: ConsoleEntry) => string } {
    const hook = options.consoleTrace
    return hook === undefined ? {} : { trace: (entry) => hook(file, entry) }
  }

  function fileText(result: FileResult, entry: FileRecord | undefined): string | undefined {
    if (result.state === 'skip') return undefined
    if (traits.quiet && result.state === 'pass') return undefined
    const label = projectLabel(result.file, displayPath(result.file.runPath ?? result.file.path))
    const header =
      result.state === 'pass'
        ? passLine(label, result.durationMs, style, result.heapUsedBytes)
        : failLine(label, result.durationMs, style, result.heapUsedBytes)
    const entries = entry?.console ?? []
    const parts: string[] = []
    if (listing) {
      if (entries.length > 0) {
        parts.push(
          consoleEntries(
            entries,
            { titleIndent: 2, stackTrace, root: record.root, ...traceOf(result.file) },
            style,
          ),
        )
      }
      parts.push(header)
      if (entry !== undefined) {
        parts.push(
          ...verboseList(
            entry.tasks,
            (test) => outcomeOf(entry, test).result,
            style,
            { expand: options.expand === true },
            entry.orders,
          ),
        )
      }
    } else {
      parts.push(header)
      if (entries.length > 0) {
        parts.push(
          consoleBlock(entries, style, stackTrace, record.root, traceOf(result.file).trace),
        )
      }
    }
    const given = result.state === 'fail' ? options.failureText?.(result) : undefined
    if (given !== undefined) {
      for (const errors of entry?.late.values() ?? []) markShown(errors)
      markShown(entry?.unhandled ?? [])
      const lazies = new Map(failuresOf(entry).map((test) => [test.id, test.lazies]))
      parts.push(
        ...given.map(
          (block) =>
            block.text +
            (block.taskId === undefined
              ? ''
              : lazyBlock(lazies.get(block.taskId), record.root, style)),
        ),
      )
    } else if (result.state === 'fail') {
      const failed = failuresOf(entry)
      // A failed test's errors hold its late ones, the same objects (`outcomeOf`).
      for (const test of failed) markShown(test.errors)
      parts.push(
        ...failed.map(
          (test) =>
            failureBlock(report, test.title, test.errors, style, stackTrace) +
            lazyBlock(test.lazies, record.root, style),
        ),
      )
      if (result.errors.length > 0) {
        const title = failed.length === 0 ? 'Test suite failed to run' : 'Errors outside the tests'
        parts.push(failureBlock(report, title, result.errors, style, stackTrace))
      }
    }
    const text = parts.join('\n')
    const notes = options.fileNotes?.(result, style) ?? []
    return notes.length === 0 || !traits.files ? text : `${text}\n${notes.join('\n')}`
  }

  return {
    name: mode,

    ...collect,

    async 'run:start'(info, announced) {
      // A file the last run started and never ended (an interrupted one under `drop`) leaves the block.
      await out.close()
      collect['run:start'](info, announced)
      Object.assign(files, zeroCounts())
      Object.assign(tests, zeroCounts())
      failedTexts.length = 0
      lastFailed = false
      runtimeErrors = 0
      queued = announced.length
      listing = lists(announced.length)
      dots?.reset()
    },

    // Without a block there is nothing to name a running file for: no handler, no label.
    ...(live
      ? {
          async 'file:start'(file: FileInfo) {
            await out.start(file.fileId, projectLabel(file, displayPath(file.runPath ?? file.path)))
          },
        }
      : {}),

    'task:end'(task, event) {
      collect['task:end'](task, event)
      if (task.type !== 'test' || event.type !== 'test-end') return undefined
      const { state } = event.result
      if (!underSkippedSuite(task.fileId, task)) tally(tests, state)
      if (state === 'queued' || state === 'running') return undefined
      return dots?.mark(state)
    },

    // An error charged to a test after it ended fails that test (and so its file): shown with it.
    unhandled(file, event) {
      collect.unhandled(file, event)
      if (file === null || event.ownerId === null) return
      const entry = record.files.get(file.fileId)
      // Only the first late error moves the test between the counts: it is the failure itself.
      if (entry?.late.get(event.ownerId)?.length !== 1) return
      // Only a test that passed moves from the passed count to the failed one.
      if (
        entry.results.get(event.ownerId)?.state === 'pass' &&
        !underSkippedSuite(file.fileId, entry.tests.get(event.ownerId))
      ) {
        passedToFailed(tests)
      }
    },

    async 'file:end'(result) {
      const { fileId } = result.file
      tally(files, result.state)
      const entry = record.files.get(fileId)
      // A file failed whole after its tests ended (its inline snapshots could not be written):
      // none of its tests count, as Jest's summary has it.
      if (result.resultsDiscarded === true) {
        for (const [id, ended] of entry?.results ?? []) {
          if (!underSkippedSuite(fileId, entry?.tests.get(id))) untally(tests, ended.state)
        }
      } else if (entry !== undefined && report.skippedSuite === 'one-result') {
        // Each outermost skipped suite is one skipped result, empty ones too, unless a test below
        // it ran: then each of its tests is counted as it ended.
        for (const group of skippedSuiteGroups(entry.tasks, entry.results)) {
          if (!group.ran) {
            tally(tests, 'skip')
            continue
          }
          for (const test of group.tests) {
            const state = entry.results.get(test.id)?.state
            if (state === undefined) continue
            tally(
              tests,
              state === 'pass' && (entry.late.get(test.id)?.length ?? 0) > 0 ? 'fail' : state,
            )
          }
        }
      }
      if (entry !== undefined) recordRootOrder(entry, result)
      const text = fileText(result, entry)
      release(fileId)
      lastFailed = result.state === 'fail'
      if (result.state === 'fail' && result.errors.length > 0) runtimeErrors++
      if (!traits.files) {
        if (text !== undefined) failedTexts.push(text)
        return
      }
      if (dots !== undefined) {
        await dots.flush()
        if (text !== undefined) dots.defer(text)
        return
      }
      if (text !== undefined) atBlank = text.endsWith('\n')
      // The file leaves the block and its text goes above it in one write.
      await out.finish(fileId, text)
    },

    async error(error, origin) {
      if (!traits.files) return
      const lead = (await dots?.leave()) ?? ''
      await print(lead + failureBlock(report, ERROR_LABELS[origin], [error], style, stackTrace))
    },

    async 'run:end'(summary: RunSummary) {
      await out.close()
      if (!traits.files) {
        await printSummary(summary)
        return
      }
      // `dot`: the dots end the row they are on; the failed files follow, a blank line apart.
      let lead = (await dots?.leave()) ?? ''
      const deferred = dots?.deferred() ?? ''
      if (deferred !== '') {
        await print(lead + deferred)
        lead = ''
      }
      const unhandled = summary.unhandled
        .filter((error) => !shown.has(error))
        .map((error) => failureBlock(report, 'Unhandled error', [error], style, stackTrace))
      const totals = options.summary !== false
      const obsolete = obsoleteBlock(summary.snapshots)
      const parts = [
        ...unhandled,
        ...(totals && obsolete !== '' ? [obsolete] : []),
        ...(totals
          ? [
              summaryLines(
                files,
                tests,
                summary.durationMs,
                snapshotLine(summary.snapshots, style, options.snapshotsAlways === true),
                queued,
                style,
                options.seed,
              ),
            ]
          : []),
      ]
      // A blank line apart from whatever came before, unless that already ended in one.
      if (parts.length > 0) {
        await print(`${lead === '' && atBlank ? '' : '\n'}${parts.join('\n')}`)
      }
      if (totals && summary.openHandles !== undefined) {
        await print(openHandlesText(summary.openHandles))
      }
    },
  }

  /**
   * The summary reporter's whole output, in the order of Jest's `SummaryReporter`: a blank line when
   * the last file did not fail, the failures again for a big run, the snapshot summary, the totals,
   * the closing line; nothing for a run with no files (Jest's `numTotalTestSuites` is 0).
   */
  async function printSummary(summary: RunSummary): Promise<void> {
    const suites = Math.max(queued, files.total)
    const lines: string[] = []
    if (suites > 0) {
      if (options.verboseRun !== true && !lastFailed) lines.push('')
      const threshold = options.failureSummaryThreshold ?? 20
      if (tests.failed + runtimeErrors > 0 && suites > threshold) {
        lines.push(style.bold('Summary of all failing tests'), ...failedTexts, '')
      }
      const snapshotLines = options.snapshotSummary?.(summary, style)
      if (snapshotLines !== undefined) {
        if (snapshotLines.length > 0) lines.push(...snapshotLines, '')
      } else {
        const obsolete = obsoleteBlock(summary.snapshots)
        if (obsolete !== '') lines.push(obsolete)
      }
      const closing = options.silent === true ? undefined : options.closingLine?.(summary, style)
      lines.push(
        [
          summaryLines(
            files,
            tests,
            summary.durationMs,
            snapshotLine(summary.snapshots, style, options.snapshotsAlways === true),
            queued,
            style,
            options.seed,
          ),
          ...(closing === undefined ? [] : [closing]),
        ].join('\n'),
      )
      await print(lines.join('\n'))
    }
    if (summary.openHandles !== undefined) await print(openHandlesText(summary.openHandles))
  }
}

/** A tally the engine adds to as events come. */
type Counts = { -readonly [K in keyof TestCounts]: TestCounts[K] }

function zeroCounts(): Counts {
  return { failed: 0, skipped: 0, passed: 0, total: 0, todo: 0 }
}

/** The names from the root suite down to `suite`, or `undefined` when its file's tree is unknown. */
function suitePath(tasks: readonly TaskNode[], suite: TaskNode): readonly string[] | undefined {
  if (tasks.length === 0) return undefined
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const path: string[] = []
  for (let at: TaskNode | undefined = suite; at?.type === 'suite'; ) {
    path.unshift(at.name)
    at = at.parentId === null ? undefined : byId.get(at.parentId)
  }
  return path
}

/** One more finished file or test in `state`'s bucket. */
/** Takes back what `tally` added for `state`. */
function untally(counts: Counts, state: TaskState): void {
  const before = { ...counts }
  tally(before, state)
  for (const key of Object.keys(counts) as (keyof Counts)[]) {
    counts[key] -= before[key] - counts[key]
  }
}

function tally(counts: Counts, state: TaskState): void {
  switch (state) {
    case 'pass':
      counts.passed++
      break
    case 'fail':
      counts.failed++
      break
    case 'skip':
      counts.skipped++
      break
    case 'todo':
      counts.todo++
      break
    case 'queued':
    case 'running':
      // A test that ends in either never ran, so it is not counted.
      return
  }
  counts.total++
}

/** A test counted as passed failed after all: it moves to the failed count, and the total stands. */
function passedToFailed(counts: Counts): void {
  counts.failed++
  counts.passed = Math.max(0, counts.passed - 1)
}
