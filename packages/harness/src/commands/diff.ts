// `provino-harness diff` (Track 12 T12.5): two NormalizedRun files, compared and judged.
import type { NormalizedRun } from '@provino/types'
import { readSubjectInputs } from '../corpus/files.ts'
import { readCorpusManifest } from '../corpus/manifest.ts'
import { applyTitleMasks } from '../corpus/title-masks.ts'
import { DIFF_KINDS, diffRuns, type ExclusionRule, type ParityReport } from '../diff.ts'
import { HarnessError } from '../errors.ts'
import { parseExclusions, parseFlakyList } from '../exclusions.ts'
import type { DiffCommand } from '../internal/cli-args.ts'
import { diffFailures, ruleExcluded } from '../internal/diff-bars.ts'
import { today as dateOf } from '../internal/guards.ts'
import { parseNormalizedRun } from '../parse-normalized-run.ts'
import { type CommandIo, failureText, readText } from './io.ts'

/**
 * Where `--suite` finds the corpus: the manifest and the committed per-subject files. Tests give
 * their own.
 * @internal
 */
export interface DiffCommandOptions {
  readonly manifestPath?: string
  readonly corpusDir?: string
}

/** Both runs, the exclusions with R2's limits and the flaky list. A bad input is a `HarnessError`. */
async function readInputs(
  command: DiffCommand,
  today: string,
  options: DiffCommandOptions,
): Promise<{
  readonly ref: NormalizedRun
  readonly cand: NormalizedRun
  readonly exclusions: readonly ExclusionRule[]
  readonly flaky: readonly string[]
  readonly compareAssertionCounts?: boolean
  readonly flakyAssertionCounts: readonly string[]
  readonly flakyMessages: readonly string[]
  readonly flakyConsole: Readonly<Record<string, readonly string[]>>
}> {
  const ref = parseNormalizedRun(await readText(command.ref, 'reference run'), command.ref)
  const cand = parseNormalizedRun(await readText(command.cand, 'candidate run'), command.cand)
  if (command.suite !== undefined) {
    const manifest = await readCorpusManifest(options.manifestPath)
    const subject = manifest.repos
      .flatMap((repo) => repo.subjects)
      .find((candidate) => candidate.id === command.suite)
    if (subject === undefined) {
      throw new HarnessError(
        'HARNESS_USAGE',
        `--suite ${command.suite} is not a subject in the corpus manifest`,
      )
    }
    // As `corpus self-diff` and `gate` do: a missing flaky list is an error, not an empty list,
    // and the subject's title masks apply to both runs.
    return {
      ref: applyTitleMasks(ref, subject.titleMasks).run,
      cand: applyTitleMasks(cand, subject.titleMasks).run,
      ...(await readSubjectInputs(subject, today, options.corpusDir)),
    }
  }
  const exclusions =
    command.exclusions === undefined
      ? []
      : parseExclusions(await readText(command.exclusions, 'exclusions'), command.exclusions, {
          today,
          calibration: command.calibration,
        })
  const list =
    command.flaky === undefined
      ? { keys: [], assertionCounts: [], messages: [], console: {} }
      : parseFlakyList(await readText(command.flaky, 'flaky list'), command.flaky)
  return {
    ref,
    cand,
    exclusions,
    flaky: list.keys,
    flakyAssertionCounts: list.assertionCounts,
    flakyMessages: list.messages,
    flakyConsole: list.console,
  }
}

function percent(matched: number, total: number): string {
  return total === 0 ? '   n/a' : `${((matched / total) * 100).toFixed(1).padStart(5)}%`
}

function tally(items: readonly string[]): string {
  if (items.length === 0) return '(none)'
  const counts = new Map<string, number>()
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1)
  return [...counts].map(([item, n]) => `${item} ${n}`).join(', ')
}

/** The summary a person reads: who, the four parities with their counts, and what is left. */
function summaryTable(report: ParityReport, reasons: readonly string[]): string {
  const { counts } = report
  const who = (side: ParityReport['reference']): string =>
    `${side.runner} ${side.runnerVersion} (${side.suite})`
  const kinds = report.diffs
    .map((diff) => diff.kind)
    .toSorted((a, b) => DIFF_KINDS.indexOf(a) - DIFF_KINDS.indexOf(b))
  const rows: [string, string][] = [
    ['reference', who(report.reference)],
    ['candidate', who(report.candidate)],
    ['mode', report.messageMode],
    ['', ''],
    [
      'status parity',
      `${percent(counts.statusMatched, counts.comparedTests)}  ${counts.statusMatched}/${counts.comparedTests}`,
    ],
    [
      'message parity',
      `${percent(counts.messageMatched, counts.failedInBoth)}  ${counts.messageMatched}/${counts.failedInBoth}`,
    ],
    [
      'snapshot parity',
      `${percent(counts.snapshotMatched, counts.snapshotFiles)}  ${counts.snapshotMatched}/${counts.snapshotFiles}`,
    ],
    [
      'suite pass',
      `${report.suitePass ? 'yes' : 'no'}  ${counts.filesMatched}/${counts.files} files`,
    ],
    [
      'excluded',
      `${ruleExcluded(counts)} by rules, ${counts.flaky} flaky, of ${counts.referenceTests} tests`,
    ],
    ['candidate only', `${counts.candidateOnlyTests} tests`],
    [
      'reference variation',
      `${report.assertionCountsCompared ? `${counts.assertionCountsSkipped} assertion counts skipped` : 'assertion counts not compared (referenceCountsAssertions: false)'}, ${counts.messagesSkipped} messages skipped, ${counts.consoleLinesLeftOut} console lines left out, ${counts.fileStatusFlaky} file statuses flaky tests explain`,
    ],
    ['', ''],
    ['diffs', tally(kinds)],
    ['excluded diffs', tally(report.excluded.map((diff) => diff.ruleId))],
    [
      'expired rules',
      report.expiredExclusions.map((rule) => `${rule.id} (${rule.expires})`).join(', ') || '(none)',
    ],
  ]
  const width = Math.max(...rows.map(([label]) => label.length))
  const lines = rows.map(([label, value]) =>
    label === '' ? '' : `${label.padEnd(width)}  ${value}`,
  )
  lines.push(
    '',
    reasons.length === 0 ? 'PASS' : `FAIL\n${reasons.map((r) => `  - ${r}`).join('\n')}`,
  )
  return `${lines.join('\n')}\n`
}

/**
 * Runs `diff`: reads both runs (`parseNormalizedRun`), the exclusions with R2's limits and the
 * flaky list, compares them with `diffRuns`, prints the `ParityReport` as JSON to `out` and the
 * summary to `err`. Exit 0 when the report passes every bar, 1 when it doesn't, 2 when an input
 * can't be read.
 * @internal
 */
export async function diffCommand(
  command: DiffCommand,
  io: CommandIo,
  options: DiffCommandOptions = {},
): Promise<number> {
  const today = dateOf(command)
  let inputs: Awaited<ReturnType<typeof readInputs>>
  try {
    inputs = await readInputs(command, today, options)
  } catch (error) {
    if (!(error instanceof HarnessError)) throw error
    io.err(`${failureText(error)}\n`)
    return 2
  }
  const report = diffRuns(
    inputs.ref,
    inputs.cand,
    {
      messageMode: command.mode,
      compareConsole: command.console,
      compareTrace: false,
      exclusions: inputs.exclusions,
      flaky: inputs.flaky,
      ...(inputs.compareAssertionCounts === undefined
        ? {}
        : { compareAssertionCounts: inputs.compareAssertionCounts }),
      flakyAssertionCounts: inputs.flakyAssertionCounts,
      flakyMessages: inputs.flakyMessages,
      flakyConsole: inputs.flakyConsole,
    },
    today,
  )
  const reasons = diffFailures(report, command)
  io.out(`${JSON.stringify(report, null, 2)}\n`)
  io.err(summaryTable(report, reasons))
  return reasons.length === 0 ? 0 : 1
}
