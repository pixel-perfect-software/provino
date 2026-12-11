import { readFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { HarnessError, readRunEnvironment } from '@provino/harness'
import type { BenchLabel, BenchResult, BenchTuning, NormalizedRun, RunRef } from '@provino/types'
import { type CheckResult, checkRunner } from './check.ts'
import { type CliCommand, parseCli, USAGE } from './cli-args.ts'
import {
  type CorpusHost,
  corpusRun,
  defaultCorpusHost,
  measureCorpusSuite,
} from './corpus-suite.ts'
import { readRunRef } from './environment.ts'
import { BenchError } from './errors.ts'
import type { ExecProcess } from './exec.ts'
import { NATIVE_ISOLATIONS, type ProvinoIsolation } from './generators/render.ts'
import { instructionsCommand } from './instructions/command.ts'
import { errorMessage } from './internal/guards.ts'
import {
  DRY_RUN_RUNNER,
  evaluateKillCheck,
  formatKillCheck,
  ISOLATION_SUITE,
  type KillCheckSuite,
  R6_SUITES,
} from './kill-check.ts'
import { listTestsCommand, type TestLists } from './list-tests.ts'
import { persistRecord, prepareOutput } from './output.ts'
import {
  checkStatusParity,
  parityLines,
  referenceRun,
  type StatusParity,
  unavailableParity,
} from './parity.ts'
import { type DayInput, evaluateDays, formatDays, parseDayRecord } from './pinned/days.ts'
import {
  formatConditions,
  readHostTuning,
  requirePinnedMachine,
  tuningConditions,
} from './pinned/tuning.ts'
import {
  buildRecord,
  defaultMachineId,
  defaultOutPath,
  formatSummary,
  requireCleanTree,
  subjectName,
} from './report.ts'
import { type BenchSubjectSpec, type RunEvent, runBench } from './run-bench.ts'
import {
  type BenchPaths,
  DEFAULT_PATHS,
  describeWrite,
  expandVariants,
  isProvinoRunner,
  parseSuiteName,
  planRunner,
  planVariant,
  type RunnerName,
  type RunnerPlan,
  type SuiteSpec,
  toSubjectSpec,
  writeSuite,
} from './suites.ts'

/**
 * Where the CLI writes. Tests pass their own.
 * @public
 */
export interface CliIo {
  out(text: string): void
  err(text: string): void
}

/**
 * Test seams: the process runner (`run` and `kill-check`), the kill-check's parity read, where the
 * repository, the generated suites and the records live, and the clock. Each defaults to the real
 * thing. `readParity` runs Jest and Provino once each, outside the timed runs, and compares their
 * reports; a test with a fake `exec` replaces it so no real runner starts.
 * @public
 */
export interface CliDeps {
  readonly exec?: ExecProcess
  readonly readParity?: (suite: SuiteSpec) => Promise<StatusParity>
  /** `list-tests`: what each runner lists in a directory. */
  readonly readLists?: (dir: string) => Promise<TestLists>
  readonly paths?: BenchPaths
  readonly now?: () => Date
  /** The machine's tuning (`undefined` off Linux). Default: read from `/sys` and `/proc`. */
  readonly readTuning?: () => BenchTuning | undefined
  /** The kill-check's corpus suites: the manifest, installs, probe, candidate, read and held trees. */
  readonly corpus?: CorpusHost
}

// The machine's tuning as it is right now.
function readTuningNow(deps: CliDeps): BenchTuning | undefined {
  return (deps.readTuning ?? readHostTuning)()
}

const processIo: CliIo = {
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
}

async function generated(suite: SuiteSpec, io: CliIo, suitesRoot: string): Promise<void> {
  io.err(describeWrite(suite, await writeSuite(suite, suitesRoot)))
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`
}

// The progress line for each timed run, and the notes the runs raised (printed once, after).
function progressReporter(
  io: CliIo,
  label: BenchLabel,
): { readonly onRun: (event: RunEvent) => void; flush(): void } {
  const warnings = new Set<string>()
  return {
    onRun: ({ benchId, subject, phase, round, rounds, outcome }) => {
      for (const warning of outcome.warnings ?? []) warnings.add(warning)
      io.err(
        `[${label}] ${benchId} ${subjectName(subject)} ${phase} ${round}/${rounds}: ${outcome.wallMs.toFixed(0)} ms, exit ${outcome.exitCode}`,
      )
    },
    flush: () => {
      for (const warning of warnings) io.err(`[${label}] note: ${warning}`)
      warnings.clear()
    },
  }
}

// What `run` and `kill-check` settle before they run anything: the commit, the clean-tree rule and
// the record's path (`defaultName` names the file when `--out` isn't given), which must be writable.
async function prepareRun(
  command: { readonly label: BenchLabel; readonly out: string | undefined },
  defaultName: string,
  deps: CliDeps,
  paths: BenchPaths,
): Promise<{ readonly ref: RunRef; readonly out: string }> {
  const now = deps.now?.()
  const ref = readRunRef({ cwd: paths.repoRoot, ...(now === undefined ? {} : { now }) })
  requireCleanTree(command.label, ref)
  // Read now, before any run, so a pinned run on an untuned machine costs nothing. The record keeps
  // the reading taken after the runs (`readTuningNow`), which `buildRecord` judges again.
  if (command.label === 'pinned') requirePinnedMachine(readTuningNow(deps))
  const out =
    command.out === undefined
      ? defaultOutPath(ref, defaultName, paths.resultsDir)
      : resolve(command.out)
  await prepareOutput(out)
  return { ref, out }
}

// The `run` command. Everything that can fail without running a benchmark is done first: reading
// the commit, refusing a dirty tree for a quotable label, planning the runners, and checking that
// the record can be written. A failure after the runs would throw away up to 16 of them per
// subject, so none is left for then; the one write that remains is atomic and keeps what it can't
// place.
async function runCommand(
  command: Extract<CliCommand, { readonly command: 'run' }>,
  io: CliIo,
  deps: CliDeps,
  paths: BenchPaths,
): Promise<number> {
  const { suite, label } = command
  const { ref, out } = await prepareRun(command, suite.name, deps, paths)
  const plans = expandVariants(command.runners, command.isolations, command.pools).map((variant) =>
    planVariant(suite, variant, { paths, bin: command.bin }),
  )
  const environment = readRunEnvironment(
    Object.fromEntries(plans.map((plan) => [plan.runner, plan.version])),
  )
  await generated(suite, io, paths.suitesRoot)

  const progress = progressReporter(io, label)
  const results = await runBench({
    benchId: suite.name,
    subjects: plans.map(toSubjectSpec),
    warmRuns: command.warm,
    coldRuns: command.cold,
    timeoutMs: command.timeoutMs,
    ...(deps.exec === undefined ? {} : { exec: deps.exec }),
    onRun: progress.onRun,
  })
  progress.flush()

  const record = buildRecord({
    label,
    ref,
    environment,
    machineId: command.machineId ?? defaultMachineId(label),
    results,
    tuning: readTuningNow(deps),
  })
  await persistRecord(record, out, io, () => io.out(formatSummary(record)))
  return results.every((result) => result.ok) ? 0 : 1
}

// Jest and Provino each once, with reports, outside the timed runs (the report flags cost time),
// then their per-test statuses compared. `checkStatusParity` reads a report from disk when it isn't
// handed one, and a missing file would be a raw ENOENT, so it is called only when both runs wrote
// a valid report. Parity is a fraction, so it is compared even when a run failed.
async function readRealParity(
  suite: SuiteSpec,
  io: CliIo,
  paths: BenchPaths,
  timeoutMs: number,
): Promise<StatusParity> {
  const jest = await checkRunner(suite, 'jest', { paths, timeoutMs })
  // The tier the speed leg measures, so the report read is the one the timed runs stand for.
  const provino = await checkRunner(suite, 'provino', { paths, timeoutMs, isolation: 'realm' })
  for (const result of [jest, provino]) {
    const { summary } = result
    const counts =
      summary === undefined ? 'no report' : `${summary.passed}/${summary.total} tests passed`
    io.err(
      `${suite.name} parity read: ${result.runner} ${result.version} ${result.ok ? 'passed' : 'FAILED'}: ${counts} in ${seconds(result.wallMs)} (not timed, not a result)`,
    )
    if (!result.ok) {
      for (const problem of result.problems) io.err(`  ${problem}`)
      for (const detail of result.details) io.err(`  ${detail}`)
    }
  }
  const jestReport = jest.parsed?.jest
  const provinoReport = provino.parsed?.provino
  if (jestReport === undefined) return unavailableParity('jest wrote no valid report')
  if (provinoReport === undefined) return unavailableParity('provino wrote no valid report')
  return await checkStatusParity(
    suite,
    { jest: jest.version, provino: provino.version },
    { paths, reports: { jest: jestReport, provino: provinoReport } },
  )
}

/** The tiers R6's isolation check compares (`registry`, `none`), planned beside `realm` on its suite. */
const KILL_CHECK_ISOLATIONS: readonly ProvinoIsolation[] = ['realm', ...NATIVE_ISOLATIONS]

// One measured suite of the gate: Jest as the baseline, then Provino at `realm`, the tier `provino jest`
// runs a project at and the one the speed check reads (and, on `ISOLATION_SUITE`, at `registry` and
// `none`, which the isolation check compares), or on a dry run Jest in Provino's place.
function planKillCheckSuite(
  entry: KillCheckSuite,
  dryRun: boolean,
  paths: BenchPaths,
): {
  readonly suite: SuiteSpec
  readonly plans: readonly RunnerPlan[]
  readonly subjects: readonly BenchSubjectSpec[]
} {
  const suite = parseSuiteName(entry.name)
  const jest = planRunner(suite, 'jest', { paths })
  const baseline = toSubjectSpec(jest)
  const tiers: readonly ProvinoIsolation[] =
    suite.name === ISOLATION_SUITE ? KILL_CHECK_ISOLATIONS : ['realm']
  if (dryRun) {
    // Jest in Provino's place: the same argv, cwd, env, caches and command, with a runner id that
    // can never be taken for Provino's record.
    const standIns: BenchSubjectSpec[] = tiers.map((isolation) => ({
      ...baseline,
      subject: { ...baseline.subject, runner: DRY_RUN_RUNNER, isolation },
    }))
    return { suite, plans: [jest], subjects: [baseline, ...standIns] }
  }
  const provino = tiers.map((isolation) => planRunner(suite, 'provino', { paths, isolation }))
  return { suite, plans: [jest, ...provino], subjects: [baseline, ...provino.map(toSubjectSpec)] }
}

// A parity read that throws fails the gate closed rather than ending the run: the timed runs still
// happen and the record is still saved.
async function readParityOrFail(
  readParity: (suite: SuiteSpec) => Promise<StatusParity>,
  suite: SuiteSpec,
): Promise<StatusParity> {
  try {
    return await readParity(suite)
  } catch (error) {
    if (!(error instanceof Error)) throw error
    return unavailableParity(
      error instanceof BenchError ? `${error.code}: ${error.message}` : errorMessage(error),
    )
  }
}

// The `kill-check` command (Track 12 R6, T12.15, provisional). Like `run`, everything that can fail
// without running a benchmark happens first: the commit, the clean-tree rule, the record's path and
// every subject's plan. Then, per measured suite: generate it, read parity (not on a dry run), and
// run the subjects interleaved. Provino's timed runs are never passed `--no-cache`: its results
// cache only orders the next run's files (D19's scheduling data), it never skips one, and every run
// is a fresh process, so no pool or daemon carries over. All numbers are measured even when parity
// failed: no run is skipped or dropped.
async function killCheckCommand(
  command: Extract<CliCommand, { readonly command: 'kill-check' }>,
  io: CliIo,
  deps: CliDeps,
  paths: BenchPaths,
): Promise<number> {
  const { label, dryRun } = command
  const { ref, out } = await prepareRun(
    command,
    dryRun ? 'kill-check-dry-run' : 'kill-check',
    deps,
    paths,
  )

  const measured = R6_SUITES.filter((entry) => entry.pending === undefined)
  const planned = measured
    .filter((entry) => entry.source !== 'corpus')
    .map((entry) => planKillCheckSuite(entry, dryRun, paths))
  const corpusSuites = measured.filter((entry) => entry.source === 'corpus')
  // Only what actually runs is named: a dry run's record claims no Provino version. A corpus suite
  // adds its own Jest's version (`jest@<suite>`) and the packed candidate's version and install key
  // as it runs.
  const runners: Record<string, string> = Object.fromEntries(
    planned.flatMap(({ plans }) => plans.map((plan) => [plan.runner, plan.version])),
  )

  const readParity =
    deps.readParity ?? ((suite: SuiteSpec) => readRealParity(suite, io, paths, command.timeoutMs))
  const parity = new Map<string, StatusParity>()
  const results: BenchResult[] = []
  const progress = progressReporter(io, label)
  // A suite that throws (its suite can't be written, a cache can't be cleared, a corpus repository
  // that isn't installed or a sandbox that fails its probe) keeps no result, so every check of it
  // fails for lack of data, and the suites before and after it keep theirs in the record (B13c
  // Gap 10).
  const failed = (suite: string, error: unknown): void => {
    if (!(error instanceof Error)) throw error
    const reason =
      error instanceof BenchError ? `${error.code}: ${error.message}` : errorMessage(error)
    io.err(
      `[${label}] ${suite} FAILED before its runs were recorded: ${reason}. Its checks fail with no result; the other suites keep theirs.`,
    )
  }
  for (const { suite, subjects } of planned) {
    try {
      await generated(suite, io, paths.suitesRoot)
      if (!dryRun) {
        const read = await readParityOrFail(readParity, suite)
        parity.set(suite.name, read)
        for (const line of parityLines(read)) io.err(`[${label}] ${suite.name} ${line}`)
      }
      // R6 fixes 10 warm and 5 cold runs, so the defaults are used and no count is passed.
      results.push(
        ...(await runBench({
          benchId: suite.name,
          subjects,
          timeoutMs: command.timeoutMs,
          ...(deps.exec === undefined ? {} : { exec: deps.exec }),
          onRun: progress.onRun,
        })),
      )
    } catch (error) {
      failed(suite.name, error)
    } finally {
      progress.flush()
    }
  }
  // The corpus suites share one sandbox probe and one packed candidate for the whole command.
  const corpus =
    corpusSuites.length === 0 ? undefined : corpusRun(deps.corpus ?? defaultCorpusHost())
  for (const entry of corpusSuites) {
    if (corpus === undefined) break
    try {
      const measuredSuite = await measureCorpusSuite(entry.name, {
        run: corpus,
        dryRun,
        repoRoot: paths.repoRoot,
        timeoutMs: command.timeoutMs,
        ...(deps.exec === undefined ? {} : { exec: deps.exec }),
        onRun: progress.onRun,
        onParity: (read) => {
          parity.set(entry.name, read)
          for (const line of parityLines(read)) io.err(`[${label}] ${entry.name} ${line}`)
        },
        log: (line) => io.err(`[${label}] ${entry.name} ${line}`),
      })
      results.push(...measuredSuite.results)
      Object.assign(runners, measuredSuite.runners)
    } catch (error) {
      failed(entry.name, error)
    } finally {
      progress.flush()
    }
  }
  const environment = readRunEnvironment(runners)

  const record = buildRecord({
    label,
    ref,
    environment,
    machineId: command.machineId ?? defaultMachineId(label),
    results,
    tuning: readTuningNow(deps),
  })
  const outcome = await persistRecord(record, out, io, () => {
    io.out(formatSummary(record))
    const verdict = evaluateKillCheck({ record, suites: R6_SUITES, parity, dryRun })
    for (const line of formatKillCheck(verdict)) io.out(line)
    return verdict.outcome
  })
  return outcome === 'GO' ? 0 : 1
}

// The `tuning` command: the conditions `pinned` needs, each read from this machine.
function tuningCommand(io: CliIo, deps: CliDeps): number {
  const conditions = tuningConditions(readTuningNow(deps))
  for (const line of formatConditions(conditions)) io.out(line)
  return conditions.every((condition) => condition.ok) ? 0 : 1
}

// The `pinned-days` command: T12.14's bar over saved records. A file that can't be read or isn't a
// record stops the check (exit 1 with the reason): no record is skipped.
async function pinnedDaysCommand(files: readonly string[], io: CliIo): Promise<number> {
  const inputs: DayInput[] = []
  for (const file of files) {
    let json: string
    try {
      json = await readFile(file, 'utf8')
    } catch (cause) {
      throw new BenchError('BENCH_DAYS_INVALID', `${file}: ${errorMessage(cause)}`, { cause })
    }
    inputs.push({ source: basename(file), record: parseDayRecord(json, basename(file)) })
  }
  const verdict = evaluateDays(inputs)
  for (const line of formatDays(verdict)) io.out(line)
  return verdict.ok ? 0 : 1
}

// The `check` command: each runner once, then each Provino runner against Jest when both ran and
// passed. Jest's report is converted once for all of them.
async function checkCommand(
  command: Extract<CliCommand, { readonly command: 'check' }>,
  io: CliIo,
  paths: BenchPaths,
): Promise<number> {
  await generated(command.suite, io, paths.suitesRoot)
  let failed = false
  const results: CheckResult[] = []
  for (const variant of expandVariants(command.runners, command.isolations, command.pools)) {
    const { runner, ...choice } = variant
    const result = await checkRunner(command.suite, runner, {
      paths,
      timeoutMs: command.timeoutMs,
      bin: command.bin,
      ...choice,
    })
    results.push(result)
    const { summary } = result
    const counts =
      summary === undefined ? 'no report' : `${summary.passed}/${summary.total} tests passed`
    io.out(
      `${result.ok ? 'PASS' : 'FAIL'} ${result.label} ${result.version} ${command.suite.name}: ${counts} in ${seconds(result.wallMs)} (local, one run: not a result)`,
    )
    for (const note of result.notes) io.out(`  ${note}`)
    if (!result.ok) {
      failed = true
      for (const problem of result.problems) io.out(`  ${problem}`)
      for (const detail of result.details) io.out(`  ${detail}`)
    }
  }
  // Each Provino runner against Jest, once both have passed: every test the same status.
  const jest = results.find((result) => result.runner === 'jest')
  if (jest === undefined) return failed ? 1 : 0
  let reference: NormalizedRun | StatusParity['unavailable']
  for (const provino of results) {
    const candidate = provino.runner
    if (!isProvinoRunner(candidate)) continue
    if (!jest.ok || !provino.ok) {
      io.out(`status parity (${provino.label}): not compared, because a run above failed`)
      continue
    }
    const versions = { jest: jest.version, provino: provino.version }
    if (reference === undefined) {
      try {
        reference = await referenceRun(command.suite, versions, {
          paths,
          ...(jest.parsed?.jest === undefined ? {} : { report: jest.parsed.jest }),
        })
      } catch (error) {
        if (!(error instanceof HarnessError)) throw error
        reference = `${error.code}: ${error.message}`
      }
    }
    // The report the run was judged on is compared, not read and validated again.
    // A `provino jest` run has no report under its candidate's name: without its own it is never compared.
    const parity =
      typeof reference === 'string'
        ? unavailableParity(reference, candidate)
        : provino.viaJest === true && provino.parsed?.provino === undefined
          ? unavailableParity(
              provino.parityUnavailable ?? `${provino.label} wrote no valid report`,
              candidate,
            )
          : await checkStatusParity(command.suite, versions, {
              paths,
              candidate,
              reference,
              ...(provino.parsed?.provino === undefined
                ? {}
                : { reports: { provino: provino.parsed.provino } }),
            })
    // Variants of one runner share its parity line's wording, so name the one it is about.
    if (provino.label !== candidate) io.out(`status parity for ${provino.label}:`)
    for (const line of parityLines(parity)) io.out(line)
    if (!parity.ok) failed = true
  }
  return failed ? 1 : 0
}

/**
 * Runs the command line and returns the exit code: 0 on success, 1 when a check or run failed, 2
 * for a usage error.
 * @public
 */
export async function runCli(
  argv: readonly string[],
  io: CliIo = processIo,
  deps: CliDeps = {},
): Promise<number> {
  try {
    const command = parseCli(argv)
    const paths = deps.paths ?? DEFAULT_PATHS
    switch (command.command) {
      case 'help':
        io.out(USAGE)
        return 0
      case 'generate':
        await generated(command.suite, io, paths.suitesRoot)
        return 0
      case 'list-tests':
        return await listTestsCommand(command.dir, io, deps.readLists)
      case 'tuning':
        return tuningCommand(io, deps)
      case 'pinned-days':
        return await pinnedDaysCommand(command.files, io)
      case 'check':
        return await checkCommand(command, io, paths)
      case 'run':
        return await runCommand(command, io, deps, paths)
      case 'kill-check':
        return await killCheckCommand(command, io, deps, paths)
      case 'profile': {
        // The profile reader loads the runner's own packages' names (core) and is only for this command.
        const { profileCommand } = await import('./profile/run.ts')
        return await profileCommand(command, io, {
          paths,
          ...(deps.now === undefined ? {} : { now: deps.now }),
        })
      }
      case 'instructions':
        return await instructionsCommand(command, io)
    }
  } catch (error) {
    if (!(error instanceof BenchError)) throw error
    io.err(`provino-bench: ${error.code}: ${error.message}`)
    if (error.code === 'BENCH_USAGE') {
      io.err('run provino-bench --help for usage')
      return 2
    }
    return 1
  }
}
