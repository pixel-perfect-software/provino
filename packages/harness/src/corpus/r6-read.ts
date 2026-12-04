// The R6 read: a Provino candidate run (`provino jest` over a subject's tree) set against the
// subject's first reference run through `diffRuns`, with the subject's own exclusions and flaky
// list and R2's limits left to the commands that judge. It is informational: it reports parity,
// never passes or fails it.
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { type DiffKind, diffRuns, type ExclusionRule, type ParityReport } from '../diff.ts'
import { HarnessError } from '../errors.ts'
import { parseNormalizedRun } from '../parse-normalized-run.ts'
import { readSubjectInputs } from './files.ts'
import type { CorpusSubject } from './manifest.ts'
import { candidateRunDir, type RepoPaths } from './paths.ts'
import { hasRun, runFile } from './run.ts'

/** The reference run a candidate is read against. */
export const REFERENCE_RUN = 1

/**
 * One candidate run's parity against reference run 1.
 * @public
 */
export interface CandidateParity {
  readonly report: ParityReport
  /** The saved `ParityReport` JSON. */
  readonly reportPath: string
  /** The one printed line. */
  readonly line: string
  /** Ids of the rules scoped to this run pair that matched no diff, in the file's order. */
  readonly unusedPairRules: readonly string[]
  /** One `WARN` line for each of them. */
  readonly warnings: readonly string[]
}

/**
 * The rules scoped to exactly this report's runner pair (a rule with no pair is not scoped, and
 * one for another pair is not this read's) that excluded no diff. Informational: a self-diff can
 * never match such a rule, so the read is the only place that can tell it has stopped matching.
 * @public
 */
export function unusedPairRules(
  exclusions: readonly ExclusionRule[],
  report: ParityReport,
): string[] {
  const matched = new Set(report.excluded.map((diff) => diff.ruleId))
  return exclusions
    .filter(
      (rule) =>
        rule.pair?.[0] === report.reference.runner &&
        rule.pair[1] === report.candidate.runner &&
        !matched.has(rule.id),
    )
    .map((rule) => rule.id)
}

function tally(kinds: readonly DiffKind[]): string {
  if (kinds.length === 0) return 'none'
  const counts = new Map<DiffKind, number>()
  for (const kind of kinds) counts.set(kind, (counts.get(kind) ?? 0) + 1)
  return [...counts].map(([kind, count]) => `${kind} ${count}`).join(', ')
}

function percent(part: number, whole: number): string {
  return whole === 0 ? 'n/a' : `${((part / whole) * 100).toFixed(1)}%`
}

/** `matched/whole (pct)`, with `n/a` for a zero denominator. */
function figure(matched: number, whole: number): string {
  return whole === 0 ? `${matched}/0 (n/a)` : `${matched}/${whole} (${percent(matched, whole)})`
}

/**
 * Reads reference run 1 and candidate run `n` of a subject, diffs them (exact messages, console
 * off because the candidate's Jest-format document carries none, no calibration) and saves the
 * `ParityReport` as `parity.json` in the candidate's directory. A missing reference run or
 * `flaky.json` is `HARNESS_CORPUS_GATE_INPUT`.
 * @public
 */
export async function candidateParity(
  paths: RepoPaths,
  subject: Pick<CorpusSubject, 'id'>,
  n: number,
  today: string,
  corpusDir?: string,
): Promise<CandidateParity> {
  if (!(await hasRun(paths, subject.id, REFERENCE_RUN))) {
    throw new HarnessError(
      'HARNESS_CORPUS_GATE_INPUT',
      `${subject.id}: reference run ${REFERENCE_RUN} is missing; run "corpus run ${subject.id}" (or --force to redo all three)`,
    )
  }
  const refFile = runFile(paths, subject.id, REFERENCE_RUN)
  const candFile = runFile(paths, subject.id, n, 'provino')
  const ref = parseNormalizedRun(await readFile(refFile, 'utf8'), refFile)
  const cand = parseNormalizedRun(await readFile(candFile, 'utf8'), candFile)
  const { exclusions, flaky } = await readSubjectInputs(subject, today, corpusDir)
  const report = diffRuns(
    ref,
    cand,
    { messageMode: 'exact', compareConsole: false, compareTrace: false, exclusions, flaky },
    today,
  )
  const unused = unusedPairRules(exclusions, report)
  const reportPath = path.join(candidateRunDir(paths, subject.id, n), 'parity.json')
  await writeFile(
    reportPath,
    `${JSON.stringify({ ...report, unusedPairRules: unused }, null, 2)}\n`,
  )
  const { counts } = report
  const line = [
    `read ${subject.id} provino #${n} against jest #${REFERENCE_RUN}:`,
    `status ${figure(counts.statusMatched, counts.comparedTests)},`,
    `message ${figure(counts.messageMatched, counts.failedInBoth)},`,
    `snapshot ${figure(counts.snapshotMatched, counts.snapshotFiles)},`,
    `compared ${counts.comparedTests} of ${counts.referenceTests} tests,`,
    `excluded ${percent(counts.excluded, counts.referenceTests)},`,
    `unexplained diffs ${report.diffs.length} (${tally(report.diffs.map((diff) => diff.kind))}),`,
    `report ${reportPath}`,
  ].join(' ')
  // Informational like the rest of the read: nothing compared is a marker, not a failure.
  const warned =
    counts.referenceTests > 0 && counts.comparedTests === 0
      ? `WARN nothing was compared (0 of ${counts.referenceTests} reference tests); ${line}`
      : line
  const warnings = unused.map(
    (id) =>
      `WARN rule ${id} (${report.reference.runner} to ${report.candidate.runner}) matched no diff in ${subject.id} provino #${n}; remove it if the difference is gone`,
  )
  return { report, reportPath, line: warned, unusedPairRules: unused, warnings }
}
