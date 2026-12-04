// The R6 read: a Provino candidate run (`provino jest` over a subject's tree) set against the
// subject's first reference run through `diffRuns`, with the subject's own exclusions and flaky
// list and R2's limits left to the commands that judge. It is informational: it reports parity,
// never passes or fails it.
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { NormalizedFile, NormalizedRun } from '@provino/types'
import { type DiffKind, diffRuns, type ParityReport } from '../diff.ts'
import { HarnessError } from '../errors.ts'
import { parseNormalizedRun } from '../parse-normalized-run.ts'
import { readSubjectInputs } from './files.ts'
import type { CorpusSubject } from './manifest.ts'
import { candidateRunDir, type RepoPaths } from './paths.ts'
import { hasRun, runFile } from './run.ts'

/** The reference run a candidate is read against. */
export const REFERENCE_RUN = 1

/**
 * The console comparison of a candidate run, kept apart from the status, message and snapshot
 * figures so those stay comparable with earlier reads.
 * @public
 */
export interface ConsoleParity {
  /** Files that printed console output in either run and are in both runs. */
  readonly compared: number
  /** Of those, files whose console output is the same in both runs. */
  readonly matched: number
  /** One diff per file whose output differs, with the reference's text and the candidate's. */
  readonly diffs: ParityReport['diffs']
}

/**
 * One candidate run's parity against reference run 1.
 * @public
 */
export interface CandidateParity {
  readonly report: ParityReport
  /** Console compared on its own: Jest attributes it per file, so the unit is a file. */
  readonly console: ConsoleParity
  /** The saved `ParityReport` JSON, with `console` added. */
  readonly reportPath: string
  /** The one printed line. */
  readonly line: string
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

function hasConsole(file: NormalizedFile): boolean {
  return (
    (file.console?.length ?? 0) > 0 || file.tests.some((test) => (test.console?.length ?? 0) > 0)
  )
}

/** The files both runs have that printed console output in either one, and how many agree. */
function consoleParity(
  ref: NormalizedRun,
  cand: NormalizedRun,
  diffs: ParityReport['diffs'],
): ConsoleParity {
  const candFiles = new Map(cand.files.map((file) => [file.file, file]))
  let compared = 0
  for (const file of ref.files) {
    const other = candFiles.get(file.file)
    if (other !== undefined && (hasConsole(file) || hasConsole(other))) compared++
  }
  const differing = new Set(diffs.map((diff) => diff.key))
  return { compared, matched: Math.max(0, compared - differing.size), diffs }
}

/**
 * Reads reference run 1 and candidate run `n` of a subject and diffs them twice: status, message
 * and snapshot parity as always (exact messages, console off, no calibration), then console on its
 * own, which adds no diff to the first report. Saves the `ParityReport` with a `console` member
 * (the count and the files whose output differs) as `parity.json` in the candidate's directory. A missing reference run or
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
  const options = { messageMode: 'exact', compareTrace: false, exclusions, flaky } as const
  const report = diffRuns(ref, cand, { ...options, compareConsole: false }, today)
  const withConsole = diffRuns(ref, cand, { ...options, compareConsole: true }, today)
  const consoleResult = consoleParity(
    ref,
    cand,
    withConsole.diffs.filter((diff) => diff.kind === 'console'),
  )
  const reportPath = path.join(candidateRunDir(paths, subject.id, n), 'parity.json')
  await writeFile(reportPath, `${JSON.stringify({ ...report, console: consoleResult }, null, 2)}\n`)
  const { counts } = report
  const line = [
    `read ${subject.id} provino #${n} against jest #${REFERENCE_RUN}:`,
    `status ${figure(counts.statusMatched, counts.comparedTests)},`,
    `message ${figure(counts.messageMatched, counts.failedInBoth)},`,
    `snapshot ${figure(counts.snapshotMatched, counts.snapshotFiles)},`,
    `console ${figure(consoleResult.matched, consoleResult.compared)},`,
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
  return { report, console: consoleResult, reportPath, line: warned }
}
