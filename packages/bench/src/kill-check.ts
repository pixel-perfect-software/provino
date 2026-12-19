// The kill-check's gate: Track 12 R6, as a pure function of a `BenchRecord` and the parity reads.
//
// This code is final (build-plan brief 12): later bundles grow its inputs (more suites run), never
// its rules. The criterion is DECISIONS D310 and is never edited to pass. (The cold bar was dropped
// by decision, D310 as amended, not to pass a run.) The verdict it prints is provisional unless the
// record is `pinned`; whether a release is GO is decided outside the tool.
//
// The record `provino-bench kill-check` writes is exactly a `BenchRecord`. It carries no verdict and
// no parity field: the speed and isolation verdict is a pure function of `record.results` (so
// anyone can re-derive it from the file), and parity is printed, because `BenchRecord` doesn't
// hold it. The one other input is `record.floors`, which is printed as information and never moves
// a bar.
import type { BenchLabel, BenchRecord, BenchResult, BenchSubject } from '@provino/types'
import { BenchError } from './errors.ts'
import { type SuiteFloorRead, suiteFloor } from './floor/bar.ts'
import { pastLimit } from './internal/limits.ts'
import { excludedPercent, overExcludedCap, type StatusParity } from './parity.ts'
import { formatRatio, table } from './report.ts'
import { type RatioInterval, ratioCi } from './stats.ts'

/**
 * R6's thresholds. Never edited to make a run pass.
 * @public
 */
export interface KillCriterion {
  /** Provino's warm time over Jest's: the CI's upper bound must be at most this (no slower than Jest). */
  readonly warmMaxRatio: number
  /** The warm target (half of Jest's time), reported beside each suite and never part of the verdict. */
  readonly warmTargetRatio: number
  /** The cold target, reported the same way. */
  readonly coldTargetRatio: number
  /** registry over none, on the medians, at most this. */
  readonly isolationMaxRatio: number
  /** The share of Jest's tests whose status Provino matches, at least this (R2). */
  readonly minStatusParity: number
}

/**
 * The criterion: no slower than Jest (1.00) on warm runs, registry/none 3.0, status parity 0.90.
 * Cold runs are reported and never decide (a cold run that is missing or failed still fails);
 * targets of 0.50 warm and 0.80 cold are reported and never decide.
 * @public
 */
export const KILL_CRITERION: KillCriterion = {
  warmMaxRatio: 1,
  warmTargetRatio: 0.5,
  coldTargetRatio: 0.8,
  isolationMaxRatio: 3,
  minStatusParity: 0.9,
}

/**
 * One suite of the gate. `source` says where it comes from: a `synthetic` suite the bench generates
 * (the default), or a `corpus` repository, whose subject marked for R6 in the corpus manifest runs
 * from its installed tree. `pending` says why it can't run yet; a pending suite is listed, never
 * measured, and keeps the verdict provisional.
 * @public
 */
export interface KillCheckSuite {
  readonly name: string
  readonly source?: 'synthetic' | 'corpus'
  readonly pending?: string
}

/**
 * R6's seven suites: the two synthetic ones and the five corpus repositories, each named by its
 * corpus repository id. Every one is measured.
 * @public
 */
export const R6_SUITES: readonly KillCheckSuite[] = [
  { name: 'app-500' },
  { name: 'mock-heavy-500' },
  { name: 'jest-extended', source: 'corpus' },
  { name: 'react-hook-form', source: 'corpus' },
  { name: 'mobx', source: 'corpus' },
  { name: 'swr', source: 'corpus' },
  { name: 'styled-components', source: 'corpus' },
]

/**
 * The suite the registry/none ratio is read on.
 * @public
 */
export const ISOLATION_SUITE = 'app-500'

/**
 * The runner id Jest takes in a dry run, in Provino's place. It is never `provino:jest`, so a dry
 * run's record can't be taken for Provino's.
 * @public
 */
export const DRY_RUN_RUNNER = 'jest-as-provino'

/**
 * A dry run's stand-in for Provino at `isolation`: Jest's own subject (the same argv, cwd, env,
 * caches and command) under `DRY_RUN_RUNNER`, so its record can never be taken for Provino's.
 * @public
 */
export function dryRunStandIn<T extends { readonly subject: BenchSubject }>(
  spec: T,
  isolation: BenchSubject['isolation'],
): T {
  return { ...spec, subject: { ...spec.subject, runner: DRY_RUN_RUNNER, isolation } }
}

type Cache = 'warm' | 'cold'

const MIN_PARITY_PERCENT = KILL_CRITERION.minStatusParity * 100

// A value to `base` decimals, raised past `limit` when it failed (`ok` false).
function shown(value: number, limit: number, ok: boolean, base = 3): string {
  return ok ? value.toFixed(base) : pastLimit(value, limit, base)
}

/**
 * Provino against Jest on one suite and cache state.
 * @public
 */
export interface SpeedCheck extends LimitCheck {
  readonly cache: Cache
  /**
   * Whether the ratio is held to the limit. A cold check is not: it is reported, and only a missing
   * result or a failed run fails it. Its `limit` is the warm limit, for reading only.
   */
  readonly gated: boolean
  /** The target for this cache state: reported, never part of the verdict. */
  readonly target: number
  /** The CI's upper bound is within the target; absent when there is no ratio. */
  readonly targetMet?: boolean
  /** Jest's CI upper bound of the wall, in ms, for this cache state. */
  readonly jestCiHighMs?: number
}

/**
 * The part of a check every limit has. `ok` ignores `limit` when the check is not gated.
 * @public
 */
export interface LimitCheck {
  /** The most the checked number may be. */
  readonly limit: number
  readonly ok: boolean
  /** Absent when a result is missing or a run failed. */
  readonly ratio?: RatioInterval
  /** Why it failed, as a sentence; absent when it passed. */
  readonly reason?: string
}

/**
 * Status parity on one suite (R2).
 * @public
 */
export interface ParityCheck {
  /** `skipped` on a dry run, where Jest stands in for Provino. It never fails the gate. */
  readonly status: 'pass' | 'fail' | 'skipped'
  readonly matched: number
  readonly total: number
  /** `matched / total`; absent when there is nothing to divide. */
  readonly share?: number
  readonly reason?: string
}

/**
 * One suite's part of the verdict.
 * @public
 */
export type SuiteVerdict =
  | {
      readonly name: string
      /** Why the suite wasn't measured. */
      readonly pending: string
    }
  | {
      readonly name: string
      readonly parity: ParityCheck
      readonly warm: SpeedCheck
      readonly cold: SpeedCheck
      /** A corpus suite's floor; absent on a suite with no floor pass. */
      readonly floor?: SuiteFloorRead
    }

type MeasuredVerdict = Exclude<SuiteVerdict, { readonly pending: string }>

function isMeasured(verdict: SuiteVerdict): verdict is MeasuredVerdict {
  return !('pending' in verdict)
}

/**
 * The registry/none check on `ISOLATION_SUITE`, for one cache state. `ratio.ratio` is the point
 * ratio of the medians, which is what is held to the limit; its CI is reported beside it.
 * @public
 */
export interface IsolationCheck extends LimitCheck {
  readonly suite: string
  readonly cache: Cache
}

/**
 * What the gate decided.
 * @public
 */
export interface KillCheckVerdict {
  readonly label: BenchLabel
  readonly dryRun: boolean
  readonly suites: readonly SuiteVerdict[]
  readonly isolation: readonly IsolationCheck[]
  /** One sentence per failed check. Empty exactly when the outcome is `GO`. */
  readonly failures: readonly string[]
  readonly outcome: 'GO' | 'NO-GO'
  /** True unless the record is pinned, every suite ran, and it isn't a dry run. */
  readonly provisional: boolean
  /** How many suites missed the speed gate with a measured ratio (a missing result is not counted). */
  readonly speedFailedSuites: number
}

type Role = 'baseline' | 'candidate' | 'registry' | 'none'

// The result a role stands for: `baseline` is Jest, `candidate` is the tier the speed check reads
// (`realm`, which `provino jest` runs every project at), `registry` and `none` are the same runner
// at those tiers, which the isolation check compares.
function find(
  record: BenchRecord,
  suite: string,
  cache: Cache,
  role: Role,
): BenchResult | undefined {
  return record.results.find(
    ({ benchId, subject, cache: resultCache }) =>
      benchId === suite &&
      resultCache === cache &&
      (role === 'baseline'
        ? subject.runner === 'jest'
        : subject.isolation === (role === 'candidate' ? 'realm' : role)),
  )
}

type Ratio = { readonly ratio: RatioInterval } | { readonly reason: string }

// The ratio of two results, or why there is none: a missing result or a failed run is no number.
function ratioOf(
  numerator: BenchResult | undefined,
  numeratorName: string,
  denominator: BenchResult | undefined,
  denominatorName: string,
): Ratio {
  if (numerator === undefined) return { reason: `no ${numeratorName} result` }
  if (denominator === undefined) return { reason: `no ${denominatorName} result` }
  if (!numerator.ok) return { reason: `the ${numeratorName} result has a failing run` }
  if (!denominator.ok) return { reason: `the ${denominatorName} result has a failing run` }
  try {
    return { ratio: ratioCi(numerator.wall.samplesMs, denominator.wall.samplesMs) }
  } catch (error) {
    if (!(error instanceof BenchError)) throw error
    return { reason: `no ratio from the samples: ${error.message}` }
  }
}

// One check of a ratio against its limit. `held` picks the number held to the limit, `failure` words
// a miss from that number (raised past the limit) and the interval. No ratio is a failure, said so.
function gate(
  record: BenchRecord,
  where: { readonly suite: string; readonly cache: Cache; readonly prefix: string },
  of: { readonly role: 'candidate' | 'registry'; readonly name: string },
  against: { readonly role: 'baseline' | 'none'; readonly name: string },
  limit: number,
  held: (ratio: RatioInterval) => number,
  failure: (heldText: string, ratio: RatioInterval) => string,
): LimitCheck {
  const { suite, cache, prefix } = where
  const got = ratioOf(
    find(record, suite, cache, of.role),
    of.name,
    find(record, suite, cache, against.role),
    against.name,
  )
  if ('reason' in got) {
    return { limit, ok: false, reason: `${prefix}: ${got.reason}, so there is no ratio` }
  }
  const { ratio } = got
  const ok = held(ratio) <= limit
  return {
    limit,
    ok,
    ratio,
    ...(ok ? {} : { reason: `${prefix}: ${failure(shown(held(ratio), limit, false), ratio)}` }),
  }
}

// The number a speed check and its target hold to their limits: the CI's upper bound, not the
// median, so exactly at a limit passes.
const upperBound = (ratio: RatioInterval): number => ratio.high

function speed(record: BenchRecord, suite: string, cache: Cache): SpeedCheck {
  const jest = find(record, suite, cache, 'baseline')
  const jestCiHighMs = jest?.ok === true ? jest.wall.ciHighMs : undefined
  const limit = KILL_CRITERION.warmMaxRatio
  const target = cache === 'warm' ? KILL_CRITERION.warmTargetRatio : KILL_CRITERION.coldTargetRatio
  const gated = cache === 'warm'
  const measured = gate(
    record,
    { suite, cache, prefix: `${suite} ${cache}` },
    { role: 'candidate', name: 'Provino realm' },
    { role: 'baseline', name: 'Jest' },
    limit,
    // A cold ratio is information: held to nothing, so with a ratio it passes; with none it fails.
    gated ? upperBound : () => 0,
    (high, ratio) =>
      `the 95% CI's upper bound ${high} is above ${limit.toFixed(2)} (median ratio ${ratio.ratio.toFixed(3)})`,
  )
  return {
    cache,
    gated,
    target,
    ...(measured.ratio === undefined ? {} : { targetMet: upperBound(measured.ratio) <= target }),
    ...(jestCiHighMs === undefined ? {} : { jestCiHighMs }),
    ...measured,
  }
}

// R6 3.3 gives the ratio of the medians, with no cache qualifier, while its configuration has both
// a warm and a cold state. The fail-closed reading: both must hold. (R3's upper-bound G-isolation
// is a different gate.)
function isolation(record: BenchRecord, cache: Cache): IsolationCheck {
  const suite = ISOLATION_SUITE
  const limit = KILL_CRITERION.isolationMaxRatio
  return {
    suite,
    cache,
    ...gate(
      record,
      { suite, cache, prefix: `isolation ${suite} ${cache}` },
      { role: 'registry', name: 'Provino registry' },
      { role: 'none', name: 'Provino none' },
      limit,
      (ratio) => ratio.ratio,
      (median) => `registry/none median ratio ${median} is above ${limit.toFixed(1)}`,
    ),
  }
}

// A share as a percentage to one decimal; a failed share never prints as the minimum.
function percent(share: number, ok: boolean): string {
  return `${shown(share * 100, MIN_PARITY_PERCENT, ok, 1)}%`
}

function parityOf(
  suite: string,
  parity: ReadonlyMap<string, StatusParity>,
  dryRun: boolean,
): ParityCheck {
  // Jest against itself proves nothing, so a dry run doesn't read parity and doesn't fail on it.
  if (dryRun) return { status: 'skipped', matched: 0, total: 0 }
  const read = parity.get(suite)
  const fail = (reason: string, matched = 0, total = 0): ParityCheck => ({
    status: 'fail',
    matched,
    total,
    reason: `${suite} parity: ${reason}`,
  })
  if (read === undefined) return fail('no parity was read')
  if (read.unavailable !== undefined) return fail(`could not compare: ${read.unavailable}`)
  if (read.referenceTests === 0) return fail('Jest reported no tests to compare')
  const share = read.statusMatched / read.referenceTests
  const counts = `${read.statusMatched}/${read.referenceTests}`
  const minimum = `${MIN_PARITY_PERCENT.toFixed(0)}%`
  // R2's T is the compared tests, so a read that leaves out too many could pass on what is left.
  const { leftOut } = read
  if (leftOut !== undefined && overExcludedCap(leftOut)) {
    return {
      ...fail(
        `${leftOut.tests} of ${leftOut.referenceTotal} reference tests were left out of the comparison (${excludedPercent(leftOut)}), over R2's cap of ${(leftOut.maxShare * 100).toFixed(0)}%`,
        read.statusMatched,
        read.referenceTests,
      ),
      share,
    }
  }
  if (share < KILL_CRITERION.minStatusParity) {
    return {
      ...fail(
        `${counts} tests have Jest's status (${percent(share, false)}), below ${minimum}`,
        read.statusMatched,
        read.referenceTests,
      ),
      share,
    }
  }
  return { status: 'pass', matched: read.statusMatched, total: read.referenceTests, share }
}

/**
 * Applies R6 to a record. It reads `record.results` only, finding each result by suite
 * (`benchId`), cache state and role: Jest is the baseline, Provino at `realm` the candidate (the
 * tier `provino jest` runs a project at) and, for the isolation check, Provino at `registry` and
 * at `none`.
 *
 * - Speed, per measured suite, warm: the upper bound of the 95% CI of the candidate/Jest median
 *   ratio is at most the threshold. Cold is reported with its CI and never held to it. In both, a
 *   missing result or a failing run fails with no ratio.
 * - Isolation, on `ISOLATION_SUITE`: the registry/none ratio of the medians is at most 3.0, warm
 *   and cold.
 * - Parity (R2): at least 90% of Jest's tests have Provino's status on every measured suite, and
 *   anything unreadable fails. A dry run skips it.
 *
 * The outcome is `NO-GO` if any check fails, or if no suite was measured. It stays `provisional`
 * unless the record is pinned, every one of `R6_SUITES` was measured (judged against that list,
 * not the caller's) and it isn't a dry run. A dry run is Jest against itself, so its outcome is
 * never `GO`. `speedFailedSuites` counts the suites with a real speed miss (a ratio over its
 * limit).
 * @public
 */
export function evaluateKillCheck(input: {
  readonly record: BenchRecord
  readonly suites: readonly KillCheckSuite[]
  readonly parity: ReadonlyMap<string, StatusParity>
  readonly dryRun: boolean
}): KillCheckVerdict {
  const { record, suites, parity, dryRun } = input
  const verdicts: SuiteVerdict[] = suites.map((suite) => {
    if (suite.pending !== undefined) return { name: suite.name, pending: suite.pending }
    // Only a corpus suite has a floor pass; the generated suites have no real timers.
    const floor = suite.source === 'corpus' ? suiteFloor(record, suite.name) : undefined
    return {
      name: suite.name,
      parity: parityOf(suite.name, parity, dryRun),
      warm: speed(record, suite.name, 'warm'),
      cold: speed(record, suite.name, 'cold'),
      ...(floor === undefined ? {} : { floor }),
    }
  })
  const measured = verdicts.filter(isMeasured)
  const isolationChecks = [isolation(record, 'warm'), isolation(record, 'cold')]

  const failures: string[] = []
  let speedFailedSuites = 0
  for (const verdict of measured) {
    const checks = [verdict.warm, verdict.cold]
    // Only a measured ratio over its limit is a speed miss: no result or a failing run timed nothing.
    // A cold ratio is never over its limit, so only warm counts.
    if (checks.some((check) => check.ratio !== undefined && !check.ok)) speedFailedSuites += 1
    failures.push(...checks.flatMap((check) => (check.reason === undefined ? [] : [check.reason])))
    if (verdict.parity.reason !== undefined) failures.push(verdict.parity.reason)
  }
  for (const check of isolationChecks) {
    if (check.reason !== undefined) failures.push(check.reason)
  }

  // Jest against itself proves nothing, so a dry run is never a GO.
  if (dryRun) failures.push('dry run: Jest stood in for Provino, so the outcome is never GO')
  if (measured.length === 0) failures.push('no suite was measured, so there is nothing to judge')
  // Completeness is R6's seven suites, not whatever list the caller passed.
  const complete = R6_SUITES.every((required) =>
    suites.some(({ name, pending }) => name === required.name && pending === undefined),
  )
  return {
    label: record.label,
    dryRun,
    suites: verdicts,
    isolation: isolationChecks,
    failures,
    outcome: failures.length === 0 ? 'GO' : 'NO-GO',
    provisional: !(record.label === 'pinned' && complete && !dryRun),
    speedFailedSuites,
  }
}

function ratioCell(check: SpeedCheck): string {
  const { ratio } = check
  if (ratio === undefined) return 'no ratio'
  return formatRatio(ratio, 'cell', { high: shown(ratio.high, check.limit, check.ok) })
}

// A check's limit and whether it held: the speed cell's bar and the isolation line's. A check that
// is not gated has no bar to show: it reads `reported`, or `reported FAIL` with no ratio.
function barText(check: LimitCheck & { readonly gated?: boolean }, digits: number): string {
  if (check.gated === false) return check.ok ? 'reported' : 'reported FAIL'
  return `<=${check.limit.toFixed(digits)} ${check.ok ? 'pass' : 'FAIL'}`
}

// The target is information: it never reaches the verdict. A miss that rounds onto the target
// (0.5004 at two decimals) prints its upper bound with the digits that tell it apart.
function targetCell(check: SpeedCheck): string {
  const text = check.target.toFixed(2)
  if (check.targetMet === undefined || check.ratio === undefined) return `${text}: no ratio`
  if (check.targetMet) return `${text}: met`
  const high = upperBound(check.ratio)
  const tie = high.toFixed(2) === text
  return `${text}: not met${tie ? ` (upper bound ${pastLimit(high, check.target, 2)})` : ''}`
}

const wholeMs = (ms: number): string => `${Math.round(ms)} ms`

// One clause of a suite's floor line: the floor against Jest's wall in a cache state. Information only.
function floorClause(check: SpeedCheck, floorMs: number, first: boolean): string {
  const jestMs = check.jestCiHighMs
  if (jestMs === undefined || !Number.isFinite(jestMs) || jestMs <= 0) {
    return `${check.cache}: no Jest result to compare the floor with`
  }
  // A file can't wait longer than the run it is in, so a floor above Jest's whole wall is an over-count.
  if (floorMs > jestMs) {
    return `${check.cache}: floor ${wholeMs(floorMs)} exceeds Jest's wall ${wholeMs(jestMs)}, so it is an over-count`
  }
  const of = `${first ? "Jest's CI upper bound " : ''}${wholeMs(jestMs)}`
  return `${check.cache} ${(floorMs / jestMs).toFixed(3)} of ${of}`
}

function floorLine(suite: MeasuredVerdict): string | undefined {
  const { floor } = suite
  if (floor === undefined) return undefined
  if ('problem' in floor) return `${suite.name} floor: not measured (${floor.problem})`
  const [a, b] = floor.readings
  const smaller = floor.basis
  const named = `${a.runner} ${wholeMs(a.floorMs)} and ${b.runner} ${wholeMs(b.floorMs)}`
  const longest = `longest file ${smaller.criticalPathFile === undefined ? '' : `${smaller.criticalPathFile} `}${wholeMs(smaller.criticalPathMs)}`
  return `${suite.name} floor: ${wholeMs(floor.floorMs)}, the smaller of ${named} (the tests' own real timers and child processes, in band; ${longest}; all files ${(smaller.workMs / 1000).toFixed(1)} s over ${floor.slots} slots); ${floorClause(suite.warm, floor.floorMs, true)}; ${floorClause(suite.cold, floor.floorMs, false)}; information only, no bar moves`
}

function parityCell(parity: ParityCheck): string {
  if (parity.status === 'skipped') return 'skipped'
  if (parity.share === undefined) return 'no data FAIL'
  const share = `${percent(parity.share, parity.status === 'pass')} (${parity.matched}/${parity.total})`
  return parity.status === 'pass' ? share : `${share} FAIL`
}

/**
 * The gate's report, as lines that each start with the record's label in brackets: the per-suite
 * table (parity, then the warm and cold ratios with their CIs, each beside its bar and its target,
 * which is information and never part of the verdict; the cold bar reads `reported`), a PENDING
 * line for each suite that can't run yet, the registry/none lines, one line per failed check, the
 * count of suites slower than Jest cold (information only) and the verdict. Ratios print to three
 * decimals.
 * @public
 */
export function formatKillCheck(verdict: KillCheckVerdict): readonly string[] {
  const tag = `[${verdict.label}]`
  const parityHeader = `parity (>=${MIN_PARITY_PERCENT.toFixed(0)}%)`
  const measured = verdict.suites.filter(isMeasured)
  const rows: (readonly string[])[] = [
    [
      'suite',
      parityHeader,
      'warm ratio (95% CI)',
      'warm bar',
      'warm target',
      'cold ratio (95% CI)',
      'cold bar',
      'cold target',
    ],
    ...measured.map((suite) => [
      suite.name,
      parityCell(suite.parity),
      ratioCell(suite.warm),
      barText(suite.warm, 2),
      targetCell(suite.warm),
      ratioCell(suite.cold),
      barText(suite.cold, 2),
      targetCell(suite.cold),
    ]),
  ]
  const out = [
    `${tag} kill-check (Track 12 R6): result reuse off (D19): the results cache only orders files, and every run is a fresh process`,
    ...table(rows).map((line) => `${tag} ${line}`),
  ]
  for (const suite of verdict.suites) {
    if ('pending' in suite) out.push(`${tag} ${suite.name}  PENDING: ${suite.pending}`)
  }
  for (const suite of measured) {
    const line = floorLine(suite)
    if (line !== undefined) out.push(`${tag} ${line}`)
  }
  for (const check of verdict.isolation) {
    const detail =
      check.ratio === undefined
        ? 'no ratio'
        : formatRatio(check.ratio, 'sentence', {
            ratio: shown(check.ratio.ratio, check.limit, check.ok),
          })
    out.push(
      `${tag} isolation ${check.suite} registry/none ${check.cache}: ${detail}, ${barText(check, 1)}`,
    )
  }
  for (const failure of verdict.failures) out.push(`${tag} NO-GO: ${failure}`)
  if (verdict.speedFailedSuites > 0) {
    out.push(
      `${tag} ${verdict.speedFailedSuites} of ${measured.length} measured suites miss the speed gate (no slower than Jest on warm runs)`,
    )
  }
  const coldSlower = measured.filter(({ cold }) => (cold.ratio?.ratio ?? 0) > 1).length
  if (coldSlower > 0) {
    out.push(
      `${tag} ${coldSlower} of ${measured.length} measured suites are slower than Jest cold (reported, not gated)`,
    )
  }
  if (verdict.dryRun) {
    out.push(
      `${tag} DRY RUN: Jest stood in for Provino (runner ${DRY_RUN_RUNNER}), so these ratios are Jest against itself. Parity was not read.`,
    )
  }
  out.push(
    `${tag} VERDICT: ${verdict.outcome}${verdict.provisional ? `, PROVISIONAL (${verdict.label})` : ''}${verdict.dryRun ? ', DRY RUN' : ''}`,
  )
  const total = R6_SUITES.length
  const decided = `A release GO is decided outside this tool, from two full ${total}-suite kill-checks on a quiet machine on different days with the same verdict.`
  const pending = verdict.suites.length - measured.length
  if (pending > 0 || measured.length < total) {
    out.push(
      `${tag} ${measured.length} of ${total} suites measured${pending > 0 ? `, ${pending} PENDING` : ''}: the verdict is provisional. ${decided}`,
    )
  } else if (verdict.provisional) {
    out.push(
      `${tag} all ${total} suites measured, but the verdict is provisional unless the record is pinned. ${decided}`,
    )
  }
  return out
}
