import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import {
  convertJest,
  diffRuns,
  HarnessError,
  type ParityDiff,
  parseJestJson,
  parseNormalizedRun,
  parseSidecarProjects,
  readRunEnvironment,
} from '@provino/harness'
import type { NormalizedRun } from '@provino/types'
import { sidecarFileOf } from './check.ts'
import { failureReason } from './internal/failure-reason.ts'
import { hasCode } from './internal/guards.ts'
import { pastLimit } from './internal/limits.ts'
import {
  type BenchPaths,
  DEFAULT_PATHS,
  type ProvinoRunner,
  type SuiteSpec,
  suiteDir,
} from './suites.ts'

/**
 * The Provino runners whose run `checkStatusParity` can compare with Jest's.
 * @public
 */
export type ParityCandidate = ProvinoRunner

/**
 * How Provino's run of a suite compares with Jest's, test by test.
 * @public
 */
export interface StatusParity {
  /** The Provino runner whose run was compared with Jest's. */
  readonly candidate: ParityCandidate
  /** True when no diff but `passing-assertions` remains: statuses and files agree, and no test is in one run only. */
  readonly ok: boolean
  /** Reference (Jest) tests. */
  readonly referenceTests: number
  /** Reference tests whose status Provino's run matches. */
  readonly statusMatched: number
  /** Tests only Provino's run has. Reported; they also fail the check as `missing-in-reference`. */
  readonly candidateOnlyTests: number
  /** Files in either run, and how many of them have the same status in both. */
  readonly files: number
  readonly filesMatched: number
  /** Every diff except `passing-assertions`: these fail the check. */
  readonly failing: readonly ParityDiff[]
  /** The `passing-assertions` diffs: reported, never failing (the check is on statuses). */
  readonly assertionDiffs: readonly ParityDiff[]
  /**
   * A read with exclusions (a corpus subject's committed rules and flaky list): the reference tests
   * left out of the comparison, so `referenceTests` counts the compared ones only. Absent when every
   * reference test was compared.
   */
  readonly leftOut?: ExcludedTests
  /** Set when the two reports could not be compared at all, with the reason. */
  readonly unavailable?: string
}

/**
 * The reference tests a read left out of its comparison, against the reference's whole count.
 * @public
 */
export interface ExcludedTests {
  /** Left out by an exclusion rule or as flaky. */
  readonly tests: number
  /** Of those, the ones left out as flaky. */
  readonly flaky: number
  /** Every test the reference ran, compared or not. */
  readonly referenceTotal: number
  /** The largest share of `referenceTotal` that may be left out (R2's cap); over it, the read fails. */
  readonly maxShare: number
}

/**
 * Whether a read left out more of the reference's tests than its cap allows.
 * @public
 */
export function overExcludedCap(excluded: ExcludedTests): boolean {
  return excluded.referenceTotal > 0 && excluded.tests / excluded.referenceTotal > excluded.maxShare
}

/**
 * A comparison's diffs in one pass: those that fail the check (every kind but
 * `passing-assertions`) and the `passing-assertions` ones, which are only reported.
 * @public
 */
export function splitParityDiffs(diffs: readonly ParityDiff[]): {
  readonly failing: readonly ParityDiff[]
  readonly assertionDiffs: readonly ParityDiff[]
} {
  const failing: ParityDiff[] = []
  const assertionDiffs: ParityDiff[] = []
  for (const diff of diffs)
    (diff.kind === 'passing-assertions' ? assertionDiffs : failing).push(diff)
  return { failing, assertionDiffs }
}

/**
 * A parity read that throws becomes an unavailable parity, which fails the gate closed, rather
 * than ending the run: the timed runs still happen and the record is still saved.
 * @public
 */
export async function parityOrUnavailable(
  read: () => Promise<StatusParity>,
): Promise<StatusParity> {
  try {
    return await read()
  } catch (error) {
    if (!(error instanceof Error)) throw error
    return unavailableParity(failureReason(error))
  }
}

/** What an unavailable comparison reports in place of counts. */
const ZERO_COUNTS = {
  referenceTests: 0,
  statusMatched: 0,
  candidateOnlyTests: 0,
  files: 0,
  filesMatched: 0,
} as const

/**
 * A parity that fails the gate closed: nothing could be compared, for this reason.
 * @public
 */
export function unavailableParity(
  reason: string,
  candidate: ParityCandidate = 'provino',
): StatusParity {
  return {
    candidate,
    ok: false,
    ...ZERO_COUNTS,
    failing: [],
    assertionDiffs: [],
    unavailable: reason,
  }
}

/**
 * Jest's report for a suite as a `NormalizedRun`: `<suite>/check/jest.json` (or
 * `options.report`, a report the caller has already parsed), converted with the suite's `jest/`
 * directory as the root (its real path, the way Provino reports it). One conversion serves every
 * candidate compared with it. Throws `HarnessError` for a report that can't be read or converted.
 * @public
 */
export async function referenceRun(
  spec: SuiteSpec,
  versions: { readonly jest: string; readonly provino: string },
  options?: {
    readonly paths?: BenchPaths
    readonly report?: ReturnType<typeof parseJestJson>
  },
): Promise<NormalizedRun> {
  const dir = suiteDir(spec, (options?.paths ?? DEFAULT_PATHS).suitesRoot)
  const jestPath = join(dir, 'check', 'jest.json')
  const rootDir = await realpath(join(dir, 'jest'))
  const jestJson = options?.report ?? parseJestJson(await readFile(jestPath, 'utf8'), jestPath)
  // The marks the check's Jest run wrote, when it wrote them (a report from before them has none).
  const sidecar = sidecarFileOf(jestPath)
  const marks = await readFile(sidecar, 'utf8').catch((error: unknown) => {
    if (hasCode(error, 'ENOENT')) return ''
    throw error
  })
  return convertJest(jestJson, {
    projects: parseSidecarProjects(marks, sidecar),
    rootDir,
    suite: spec.name,
    runnerVersion: versions.jest,
    env: readRunEnvironment({ jest: versions.jest, provino: versions.provino }),
  })
}

/**
 * Compares the reports `checkRunner` wrote for Jest and a Provino candidate on a suite
 * (`<suite>/check/jest.json` and `<candidate>.json`; `options.candidate` is `provino`, on the
 * `jest/` tree, or `provino-native`, on the `native/` tree, whose test files have the same names
 * and so the same keys). Jest's is converted by `referenceRun`, and `diffRuns` compares the two
 * by test key with no exclusions, messages, console or trace off: the check is on statuses. Any
 * diff but `passing-assertions` fails it, so a file or test in one run only does too. A report
 * the caller has already parsed (`CheckResult.parsed`) goes in `options.reports`, so it is not read
 * and validated a second time; one that is left out is read from its file. A caller comparing
 * several candidates with Jest converts Jest's report once and passes it as `options.reference`.
 * @public
 */
export async function checkStatusParity(
  spec: SuiteSpec,
  versions: { readonly jest: string; readonly provino: string },
  options?: {
    readonly paths?: BenchPaths
    readonly candidate?: ParityCandidate
    readonly reference?: NormalizedRun
    readonly reports?: {
      readonly jest?: ReturnType<typeof parseJestJson>
      readonly provino?: NormalizedRun
    }
  },
): Promise<StatusParity> {
  const paths = options?.paths ?? DEFAULT_PATHS
  const candidate = options?.candidate ?? 'provino'
  const provinoPath = join(suiteDir(spec, paths.suitesRoot), 'check', `${candidate}.json`)
  try {
    const jestRun =
      options?.reference ??
      (await referenceRun(spec, versions, {
        paths,
        ...(options?.reports?.jest === undefined ? {} : { report: options.reports.jest }),
      }))
    const provinoRun =
      options?.reports?.provino ??
      parseNormalizedRun(await readFile(provinoPath, 'utf8'), provinoPath)
    const report = diffRuns(jestRun, provinoRun, {
      messageMode: 'none',
      compareConsole: false,
      compareTrace: false,
      exclusions: [],
    })
    const { failing, assertionDiffs } = splitParityDiffs(report.diffs)
    return { candidate, ok: failing.length === 0, ...report.counts, failing, assertionDiffs }
  } catch (error) {
    // A report the check already read can still fail the converter or the diff (a repeated test
    // key, say). That is a failed comparison, not a crash of the bench.
    if (!(error instanceof HarnessError)) throw error
    return unavailableParity(`${error.code}: ${error.message}`, candidate)
  }
}

/**
 * The excluded share as a percentage, with enough decimals that a share over the cap never prints
 * as the cap.
 * @public
 */
export function excludedPercent(excluded: ExcludedTests): string {
  const share = excluded.referenceTotal === 0 ? 0 : (excluded.tests / excluded.referenceTotal) * 100
  return `${pastLimit(share, excluded.maxShare * 100, 1)}%`
}

function describeDiff(diff: ParityDiff, candidate: ParityCandidate): string {
  return `${diff.key} ${diff.kind}: jest ${diff.ref ?? '(none)'}, ${candidate} ${diff.cand ?? '(none)'}`
}

/**
 * The lines the check prints for a comparison: the verdict with the counts, then up to `limit`
 * examples of each kind of diff.
 * @public
 */
export function parityLines(parity: StatusParity, limit = 3): readonly string[] {
  const { candidate } = parity
  if (parity.unavailable !== undefined) {
    return [`FAIL status parity: could not compare jest and ${candidate}: ${parity.unavailable}`]
  }
  const excluded = parity.leftOut
  const compared =
    excluded === undefined
      ? `${parity.statusMatched}/${parity.referenceTests} reference tests have the same status`
      : `${parity.statusMatched}/${parity.referenceTests} compared tests have the same status (${excluded.tests} of ${excluded.referenceTotal} reference tests excluded, ${excluded.flaky} of them flaky)`
  const lines = [
    `${parity.ok ? 'PASS' : 'FAIL'} status parity (${candidate}): ${compared}; ${parity.filesMatched}/${parity.files} files; ${parity.candidateOnlyTests} candidate-only tests`,
  ]
  if (excluded !== undefined && overExcludedCap(excluded)) {
    lines.push(
      `  excluded ${excludedPercent(excluded)} of the reference's tests, over R2's cap of ${(excluded.maxShare * 100).toFixed(0)}%`,
    )
  }
  for (const diff of parity.failing.slice(0, limit))
    lines.push(`  ${describeDiff(diff, candidate)}`)
  if (parity.failing.length > limit) lines.push(`  ... and ${parity.failing.length - limit} more`)
  if (parity.assertionDiffs.length === 0) {
    lines.push('passing-assertion diffs: 0')
  } else {
    lines.push(
      `passing-assertion diffs: ${parity.assertionDiffs.length} tests (reported, not a failure: the check is on statuses)`,
    )
    for (const diff of parity.assertionDiffs.slice(0, limit))
      lines.push(`  ${describeDiff(diff, candidate)}`)
  }
  return lines
}
