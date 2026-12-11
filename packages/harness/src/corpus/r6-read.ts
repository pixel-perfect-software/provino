// The R6 read: a Provino candidate run (`provino jest` over a subject's tree) set against the
// subject's first reference run through `diffRuns`, with the subject's own exclusions and flaky
// list and R2's limits left to the commands that judge. It is informational: it reports parity,
// never passes or fails it.
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { NormalizedRun } from '@provino/types'
import {
  type DiffKind,
  diffRuns,
  type ExclusionRule,
  fileHasConsole,
  fileOf,
  type ParityDiff,
  type ParityReport,
  STATUS_FAMILY,
} from '../diff.ts'
import { HarnessError } from '../errors.ts'
import { scopedTo, usedRuleIds } from '../internal/diff-bars.ts'
import { today as currentDate } from '../internal/guards.ts'
import { testKey } from '../normalize.ts'
import type { CorpusDeps } from './deps.ts'
import { readSubjectInputs } from './files.ts'
import type { CorpusRepo, CorpusSubject } from './manifest.ts'
import { candidateRunDir, type RepoPaths, repoPaths } from './paths.ts'
import { currentRunMeta, hasRun, type RunMeta, runFile, runReference } from './run.ts'
import { readSubjectRun } from './title-masks.ts'

/** The reference run a candidate is read against. */
export const REFERENCE_RUN = 1

/**
 * `HARNESS_CORPUS_GATE_INPUT` for a subject whose reference run 1 is not on disk; `hint` is the
 * caller's own advice (`run "corpus run <id>" first`).
 * @internal
 */
export function missingReferenceRun(subjectId: string, hint: string): HarnessError {
  return new HarnessError(
    'HARNESS_CORPUS_GATE_INPUT',
    `${subjectId}: reference run ${REFERENCE_RUN} is missing; ${hint}`,
  )
}

/**
 * What the R6 read of a subject needs before any candidate run starts: reference run 1 on disk
 * (`missingReferenceRun` with `hint` when it is not) and the subject's committed exclusions and
 * flaky list (`readSubjectInputs`'s own errors). One check for `readCandidate` and
 * `corpus run --candidate provino`.
 * @internal
 */
export async function requireReadInputs(
  paths: RepoPaths,
  subject: Pick<CorpusSubject, 'id' | 'referenceCountsAssertions'>,
  options: {
    readonly today: string
    readonly corpusDir?: string | undefined
    readonly hint: string
  },
): Promise<void> {
  if (!(await hasRun(paths, subject.id, REFERENCE_RUN))) {
    throw missingReferenceRun(subject.id, options.hint)
  }
  await readSubjectInputs(subject, options.today, options.corpusDir)
}

/**
 * The console comparison, apart from the status, message and snapshot figures. Jest attributes
 * console per file, so the unit is a file.
 */
interface ConsoleParity {
  /** Files in both runs that have console in either and that the diff compares. */
  readonly compared: number
  /** Of those, files with no console diff. */
  readonly matched: number
  /** The console diffs no rule excluded. */
  readonly diffs: readonly ParityDiff[]
}

/**
 * One candidate run's parity against reference run 1.
 * @public
 */
export interface CandidateParity {
  readonly report: ParityReport
  /** The saved `parity.json` (a `SavedParity`). */
  readonly reportPath: string
  /** The one printed line. */
  readonly line: string
  /** One `WARN` line for each rule scoped to this run pair that excluded no diff. */
  readonly warnings: readonly string[]
}

/**
 * What `parity.json` holds: the report (with no console diff in it), the ids of the rules scoped
 * to this run pair that excluded no diff, and the console comparison.
 * @internal
 */
export interface SavedParity extends ParityReport {
  readonly unusedPairRules: readonly string[]
  readonly console: ConsoleParity
}

/**
 * The files both runs have that print console in either, and that the diff compares: a file whose
 * tests are all flaky or all out of T (an excluded status diff) is left out, by the predicate
 * `diffRuns` uses for its compared tests. `matched` is the compared files with no console diff.
 */
function consoleParity(
  ref: NormalizedRun,
  cand: NormalizedRun,
  full: ParityReport,
  flaky: ReadonlySet<string>,
  diffs: readonly ParityDiff[],
): ConsoleParity {
  const outOfT = new Set(full.excluded.filter((d) => STATUS_FAMILY.has(d.kind)).map((d) => d.key))
  const candFiles = new Map(cand.files.map((file) => [file.file, file]))
  const compared = new Set<string>()
  for (const file of ref.files) {
    const other = candFiles.get(file.file)
    if (other === undefined || !(fileHasConsole(file) || fileHasConsole(other))) continue
    const left = file.tests.map((test) => testKey(test.id))
    if (left.length > 0 && left.every((key) => flaky.has(key) || outOfT.has(key))) continue
    compared.add(file.file)
  }
  const differing = new Set(diffs.map((diff) => fileOf(diff.key)))
  const matched = [...compared].filter((file) => !differing.has(file)).length
  return { compared: compared.size, matched, diffs }
}

/**
 * The rules scoped to exactly this report's runner pair (a rule with no pair is not scoped, and
 * one for another pair is not this read's) that excluded no diff: expired, matching nothing, or
 * matching only flaky keys. Informational: a self-diff can never match such a rule, so the read
 * is the only place that can tell it has stopped matching.
 */
function unusedPairRules(exclusions: readonly ExclusionRule[], report: ParityReport): string[] {
  const scoped = exclusions.filter((rule) =>
    scopedTo(rule.pair, report.reference.runner, report.candidate.runner),
  )
  if (scoped.length === 0) return []
  const used = usedRuleIds(report)
  return scoped.filter((rule) => !used.has(rule.id)).map((rule) => rule.id)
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
 * Reads reference run 1 and candidate run `n` of a subject and diffs them once (exact messages,
 * console on, no calibration). The console diffs are split off the report, so its status, message
 * and snapshot figures are as with console off, and feed the per-file console figure. Saves a
 * `SavedParity` as `parity.json` in the candidate's directory. A missing reference run or
 * `flaky.json` is `HARNESS_CORPUS_GATE_INPUT`.
 * @public
 */
export async function candidateParity(
  paths: RepoPaths,
  subject: Pick<CorpusSubject, 'id' | 'titleMasks' | 'referenceCountsAssertions'>,
  n: number,
  today: string,
  corpusDir?: string,
): Promise<CandidateParity> {
  if (!(await hasRun(paths, subject.id, REFERENCE_RUN))) {
    throw missingReferenceRun(
      subject.id,
      `run "corpus run ${subject.id}" (or --force to redo all three)`,
    )
  }
  const refFile = runFile(paths, subject.id, REFERENCE_RUN)
  const candFile = runFile(paths, subject.id, n, 'provino')
  const { run: ref } = await readSubjectRun(refFile, subject)
  const { run: cand } = await readSubjectRun(candFile, subject)
  const {
    exclusions,
    compareAssertionCounts,
    flaky,
    flakyAssertionCounts,
    flakyMessages,
    flakyConsole,
  } = await readSubjectInputs(subject, today, corpusDir)
  const full = diffRuns(
    ref,
    cand,
    {
      messageMode: 'exact',
      compareConsole: true,
      compareTrace: false,
      exclusions,
      compareAssertionCounts,
      flaky,
      flakyAssertionCounts,
      flakyMessages,
      flakyConsole,
    },
    today,
  )
  const report: ParityReport = {
    ...full,
    diffs: full.diffs.filter((diff) => diff.kind !== 'console'),
    excluded: full.excluded.filter((diff) => diff.kind !== 'console'),
  }
  const consoleResult = consoleParity(
    ref,
    cand,
    full,
    new Set(flaky),
    full.diffs.filter((diff) => diff.kind === 'console'),
  )
  // From `full`, which keeps the console exclusions `report` drops: a pair rule that excluded a console diff is used.
  const unused = unusedPairRules(exclusions, full)
  const reportPath = path.join(candidateRunDir(paths, subject.id, n), 'parity.json')
  const saved: SavedParity = { ...report, unusedPairRules: unused, console: consoleResult }
  await writeFile(reportPath, `${JSON.stringify(saved, null, 2)}\n`)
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
    ...(report.assertionCountsCompared
      ? []
      : ['assertion counts not compared (referenceCountsAssertions: false),']),
    `report ${reportPath}`,
  ].join(' ')
  // Informational like the rest of the read: nothing compared is a marker, not a failure.
  const warned =
    counts.referenceTests > 0 && counts.comparedTests === 0
      ? `WARN nothing was compared (0 of ${counts.referenceTests} reference tests); ${line}`
      : line
  const expired = new Map(report.expiredExclusions.map((rule) => [rule.id, rule.expires]))
  const warnings = unused.map((id) => {
    const who = `WARN rule ${id} (${report.reference.runner} to ${report.candidate.runner})`
    const expires = expired.get(id)
    return expires === undefined
      ? `${who} excluded no diff in ${subject.id} provino #${n}; check whether the difference is gone`
      : `${who} expired on ${expires}, so it excluded nothing in ${subject.id} provino #${n}; review it or let it go`
  })
  return { report, reportPath, line: warned, warnings }
}

/** The candidate run the R6 read keeps for one build of Provino: run 1 (`provino-1`). */
const R6_CANDIDATE_RUN = 1

/**
 * What `readCandidate` says about the candidate run it read: whether it ran now, its exit code
 * (`null` when a signal ended it) and its test counts.
 * @public
 */
export interface CandidateRunFacts {
  readonly ran: boolean
  readonly exitCode: number | null
  readonly tests: { readonly total: number; readonly failed: number }
}

function runFacts(meta: RunMeta): Omit<CandidateRunFacts, 'ran'> {
  return {
    exitCode: meta.exitCode ?? null,
    tests: { total: meta.tests, failed: meta.statuses.failed ?? 0 },
  }
}

/**
 * The R6 read of one subject, as `corpus run <id> --candidate provino` makes it: candidate run
 * `R6_CANDIDATE_RUN` is kept when it was made from this install (`installKey`) and run again
 * (`runReference` with the candidate) when it was not, then read against reference run 1 with the
 * subject's own `exclusions.json` and `flaky.json` (`candidateParity`). Reference run 1 and the
 * subject's inputs are checked before any run starts: a missing one is
 * `HARNESS_CORPUS_GATE_INPUT`. `ran` says whether the candidate ran now; `exitCode` is that run's
 * exit code from its `meta.json` (`null` when a signal ended it) and `tests` its total and failed
 * test counts, so a caller can hold later runs of the same build to them. A stored run of this
 * install is kept (`currentRunMeta`, the rule `corpus run --candidate` keeps a run by), one a
 * signal ended included; one whose `meta.json` records no exit code (written before they were
 * recorded) is run again. A malformed stored `meta.json` is `HARNESS_RESULT_INVALID`.
 * @public
 */
export async function readCandidate(
  repo: CorpusRepo,
  subject: CorpusSubject,
  options: {
    readonly workRoot: string
    readonly candidate: { readonly from: string; readonly key: string }
    /** Default: the current UTC date. */
    readonly today?: string
    readonly corpusDir?: string
    readonly deps?: CorpusDeps
    /** Default: the real `runReference` (tests pass a fake). */
    readonly runReference?: typeof runReference
  },
): Promise<CandidateParity & CandidateRunFacts> {
  const paths = repoPaths(options.workRoot, repo)
  const today = options.today ?? currentDate({})
  await requireReadInputs(paths, subject, {
    today,
    corpusDir: options.corpusDir,
    hint: `run "corpus run ${subject.id}" first`,
  })
  const n = R6_CANDIDATE_RUN
  // A run whose exit was never recorded says nothing a later run can be held to, so it is made again.
  const stored = await currentRunMeta(paths, subject.id, n, 'provino', options.candidate.key)
  const kept = stored !== undefined && stored.exitCode !== undefined
  const meta = kept
    ? stored
    : await (options.runReference ?? runReference)(repo, subject, n, {
        workRoot: options.workRoot,
        ...(options.deps === undefined ? {} : { deps: options.deps }),
        candidate: options.candidate,
      })
  const read = await candidateParity(paths, subject, n, today, options.corpusDir)
  return { ...read, ran: !kept, ...runFacts(meta) }
}
