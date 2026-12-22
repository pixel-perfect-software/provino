import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import type { BenchLabel } from '@provino/types'
import { BenchError } from './errors.ts'
import { DEFAULT_RUN_TIMEOUT_MS, isTimerMs, MAX_RUN_TIMEOUT_MS } from './exec.ts'
import { PROVINO_ISOLATIONS, type ProvinoIsolation } from './generators/render.ts'
import { DEFAULT_WORK_DIR, type InstructionsCommand, parseLegs } from './instructions/command.ts'
import { errorMessage } from './internal/guards.ts'
import {
  CORPUS_PROFILE_RUNNERS,
  CORPUS_PROFILE_SUBJECTS,
  type CorpusProfileRunner,
  PROFILE_CACHES,
  PROFILE_RUNNERS,
  type ProfileCache,
  type ProfilePool,
  type ProfileRunner,
} from './profile/options.ts'
import { parseLabel, runsProblem } from './report.ts'
import { DEFAULT_COLD_RUNS, DEFAULT_WARM_RUNS } from './run-bench.ts'
import {
  BENCH_POOLS,
  type BenchPool,
  BIN_KINDS,
  type BinKind,
  isProvinoRunner,
  parseSuiteName,
  RUNNERS,
  type RunnerName,
  type SuiteSpec,
  TIMED_RUNNERS,
  type TimedRunnerName,
} from './suites.ts'

/**
 * A parsed command line.
 * @public
 */
export type CliCommand =
  | { readonly command: 'help' }
  | { readonly command: 'generate'; readonly suite: SuiteSpec }
  | { readonly command: 'list-tests'; readonly dir: string }
  | { readonly command: 'tuning' }
  | { readonly command: 'pinned-days'; readonly files: readonly string[] }
  | {
      readonly command: 'check'
      readonly suite: SuiteSpec
      readonly runners: readonly RunnerName[]
      /** Which Provino bin the Provino runners run. */
      readonly bin: BinKind
      /** The isolation tiers asked for; each Provino runner runs at every one. Empty: the default. */
      readonly isolations: readonly ProvinoIsolation[]
      /** The pools asked for, the same way. Empty: the config's. */
      readonly pools: readonly BenchPool[]
      /** The longest one run may take, in milliseconds. */
      readonly timeoutMs: number
    }
  | {
      readonly command: 'run'
      readonly suite: SuiteSpec
      readonly runners: readonly TimedRunnerName[]
      /** Which Provino bin the Provino runners run. */
      readonly bin: BinKind
      readonly isolations: readonly ProvinoIsolation[]
      readonly pools: readonly BenchPool[]
      readonly warm: number
      readonly cold: number
      readonly label: BenchLabel
      readonly out: string | undefined
      readonly machineId: string | undefined
      /** The longest one run may take, in milliseconds. */
      readonly timeoutMs: number
    }
  | {
      readonly command: 'kill-check'
      readonly label: BenchLabel
      /** Run Jest in Provino's place: the gate's plumbing, never a quotable record. */
      readonly dryRun: boolean
      readonly out: string | undefined
      readonly machineId: string | undefined
      /** The longest one run may take, in milliseconds. */
      readonly timeoutMs: number
    }
  | {
      readonly command: 'profile'
      readonly target:
        | {
            readonly kind: 'suite'
            readonly suite: SuiteSpec
            readonly runner: ProfileRunner
            readonly bin: BinKind
            readonly cache: ProfileCache
            readonly pool: ProfilePool | undefined
            readonly maxWorkers: number | undefined
            /** The Provino runner's isolation tier; `undefined` runs the suite's default config. */
            readonly isolation: ProvinoIsolation | undefined
          }
        | { readonly kind: 'self' }
        | {
            /** An R6 corpus subject, profiled in a held tree under the harness's isolation. */
            readonly kind: 'corpus'
            /** The corpus repository id (one of `CORPUS_PROFILE_SUBJECTS`). */
            readonly repo: string
            readonly runner: CorpusProfileRunner
            readonly cache: ProfileCache
            readonly maxWorkers: number | undefined
          }
      /** V8's sampling interval, in microseconds. */
      readonly intervalUs: number
      /** The directory the profiles and summary go to. */
      readonly out: string | undefined
      readonly timeoutMs: number
    }
  | InstructionsCommand

/**
 * The usage text.
 * @public
 */
export const USAGE: string = `provino-bench: Provino's benchmark protocol (Track 12 R5)

Usage:
  provino-bench generate <suite>
  provino-bench check <suite> --runner jest [--runner vitest] [--runner provino] [--runner provino-native]
                    [--runner provino-vitest] [--bin source|built]
                    [--isolation registry|none|realm]... [--pool forks|threads]... [--timeout ${DEFAULT_RUN_TIMEOUT_MS / 60_000}]
  provino-bench run <suite> --runner jest|vitest|provino|provino-native [--runner ...]
                    [--bin source|built] [--isolation registry|none|realm]... [--pool forks|threads]...
                    [--warm ${DEFAULT_WARM_RUNS}] [--cold ${DEFAULT_COLD_RUNS}] [--label local|desktop|pinned]
                    [--timeout ${DEFAULT_RUN_TIMEOUT_MS / 60_000}] [--out <file>] [--machine-id <id>]
  provino-bench kill-check [--label local|desktop|pinned] [--dry-run] [--out <file>]
                    [--machine-id <id>] [--timeout ${DEFAULT_RUN_TIMEOUT_MS / 60_000}]
  provino-bench tuning
  provino-bench pinned-days <record.json> <record.json> <record.json> [...]
  provino-bench profile <suite> --runner provino|provino-native|jest [--bin source|built]
                    [--cache warm|cold] [--pool forks|threads] [--isolation registry|none|realm]
                    [--maxWorkers n] [--interval <us>] [--out <dir>] [--timeout ${DEFAULT_RUN_TIMEOUT_MS / 60_000}]
  provino-bench profile --self [--interval <us>] [--out <dir>] [--timeout ${DEFAULT_RUN_TIMEOUT_MS / 60_000}]
  provino-bench profile <r6 repo> --runner provino|jest [--cache warm|cold] [--maxWorkers n]
                    [--interval <us>] [--out <dir>] [--timeout ${DEFAULT_RUN_TIMEOUT_MS / 60_000}]
  provino-bench list-tests <project dir>
  provino-bench instructions [--legs a,b] [--baseline <record>] [--out <file>] [--runs 1]
                    [--wall-runs 5] [--plant] [--no-cachegrind] [--no-signals] [--no-build]
                    [--sha <commit>] [--work-dir <dir>] [--summary-file <file>]

Suites: app-N, mock-heavy-N (N from 1 to 9999), isolate-heavy.
Runners: jest, vitest, and provino, which runs the provino bin on the suite's jest/ tree (all cores
  but one, the default) at isolation registry, with its results cache kept (it only orders files).
  provino-native runs the same bin on the suite's native/ tree, which uses Provino's own API
  (\`import { test, expect } from 'provino'\`), with its own config (provino.config.ts).
  --bin picks which Provino bin the Provino runners (not Jest or Vitest) run: source (the default,
  \`src/cli.ts\` under --conditions=provino-source, no build needed) or built (\`dist/cli.js\`, what a
  user runs; it needs \`pnpm build\` first). \`check\` and \`run\` ignore it for Jest and Vitest;
  \`profile --runner jest\` refuses it.
  --isolation and --pool (check and run) pick Provino's isolation tier and worker pool, and only
  the Provino runners take them (a run of only jest or vitest refuses them, exit 2; beside a
  Provino runner they leave Jest and Vitest at their defaults). Repeat one to compare: \`--runner
  provino-native --isolation registry --isolation none\` times both tiers interleaved in one record,
  and with both flags repeated every tier and pool pair is a subject. A subject is named by its
  record id and tier, \`provino:native (none)\`, with \`:threads\` or \`:forks\` after the id when
  --pool was given (\`provino:native:threads (none)\`); its command line shows both flags' effect.
  provino-vitest (check only) is not a Provino runner for these flags: it ignores --pool and
  --isolation, as Jest and Vitest do. It runs \`provino vitest run\` on the suite's vitest/ tree, judged on
  Vitest's JSON report; nothing times it yet.
  \`check\` requires every test to pass; with --runner jest in the same check it also requires
  Provino's per-test statuses to equal Jest's.
profile: runs a suite once under node --cpu-prof (the coordinator and every forked worker write a
  .cpuprofile) and writes summary.json and summary.txt beside them: time by phase (worker start,
  transform, resolve, module load and evaluate, environment, test runtime and bodies, messaging,
  reporting), the structural rows, per-worker boot, and the top self-time functions. --cache warm
  (the default) first does one run to fill the caches (a suite profile's is unprofiled; a corpus profile's runs under
  the profiled run's node flags and its profiles are discarded); cold deletes them. --self profiles
  this repository's own test run (pnpm test:provino's command; needs pnpm build) and takes no suite
  or --runner. --runner jest is summarized by package only, and runs in band (one process, no
  worker profiles) unless --maxWorkers is given: its forked workers can hang under --cpu-prof.
  --isolation (once, Provino runners only, as for run: realm is --runner provino's) picks the
  tier's config, provino.realm.config.mjs for realm (a jsdom suite at realm runs provino jest on
  the tree's jest.config.json); without it the suite's default config runs.
  The profiler slows the run: compare shares, never its ms with a timed run. It is never a result.
  Default --out is .results/profiles/<time>-<suite>-<runner>[-<tier>]-<bin>-<sha7>/ and must not
  exist.
  A corpus subject (${CORPUS_PROFILE_SUBJECTS.join(', ')}) runs in a tree held as the kill-check
  holds it, under the harness's sandbox (from your own terminal, after the sandbox probe):
  --runner provino is provino jest from the packed build (pnpm build first) at its default tier,
  realm; --runner jest is the repository's own Jest. Both write Jest's JSON report. Jest runs in band
  unless --maxWorkers; give both the same --maxWorkers to compare them. --bin, --isolation and --pool
  are refused. The summary adds module evaluation by package.
list-tests: U2. Jest's --listTests --json and \`provino jest --listTests --json\` in a project directory
  (its own Jest when it has one), compared as sets. Exit 0 when they are the same set, 1 when not.
kill-check: Track 12 R6 on the R6 suite set: Provino against Jest, with the 10 warm and
  5 cold runs R6 fixes (so no --warm or --cold), plus registry/none on app-500, on app-500,
  mock-heavy-500 and the five corpus repositories (each against its own installed Jest, under the
  harness's sandbox). The speed gate is on warm runs only: cold speed ratios
  (Provino ÷ Jest) are printed and never judged, but a cold run that failed or has no result still
  fails. The verdict is PROVISIONAL unless the label is pinned and every suite ran; a release GO is
  decided outside the tool, from two full kill-checks on a quiet machine on different days with the
  same verdict. Exit 0 when no measured check failed, which on a PROVISIONAL verdict is
  not a GO decision; 1 for NO-GO,
  or when no verdict was reached (a refusal or a failure: it prints an error and no VERDICT line).
  --dry-run runs Jest in Provino's place, so every ratio is about 1.0 and the verdict is NO-GO; it
  needs --label local and is never a result, and its exit 1 says nothing about the plumbing.
tuning: reads the machine's governor, turbo, SMT, pinned and isolated cores, container and network from
  /sys and /proc and prints each condition the pinned label needs as ok or FAIL, with the host
  command that fixes it. Exit 0 when all hold. kill-check and run check it first for --label pinned.
pinned-days: T12.14's bar. Jest's median on app-500, warm and cold, in saved pinned records from at
  least 3 different UTC days, must each be within 2% of their mean. A record from another machine,
  Node or Jest, or on an untuned machine, is a problem. Exit 0 on PASS, 1 on FAIL.
instructions: T12.13's regression guard, with T2.12's, T5.14's and T3.12's. Each leg (the app-50,
  mock-heavy-50 and isolate-heavy suites in one inline worker; the loader's e2e fixture; core's
  workload; transform, hoist, resolve and the warm transform cache over fixed corpora) runs on the
  built packages under valgrind cachegrind with V8 --single-threaded --no-opt --predictable
  --no-incremental-marking-task --no-minor-gc-task (no collection from a delayed task)
  --predictable-gc-schedule (a fixed young generation) and one libuv thread, and its instruction count is compared with --baseline (a record from main): +1.5%
  flags a suite or the loader leg, +20% core and the T3.12 legs. A baseline counted with other V8
  flags is refused. Wall times print as local signals. The record goes to .results/. Linux only
  (valgrind); --no-cachegrind gives the wall signals anywhere. --plant shows a real +2% rise flagged
  and a +1% one not. Exit 1 when a leg regressed or failed.
Options: each applies only to the commands above that show it.
  --warm, --cold   Timed runs per subject: whole numbers of 1 or more. The R5 protocol is
                   ${DEFAULT_WARM_RUNS} warm and ${DEFAULT_COLD_RUNS} cold. desktop and pinned records need at least that
                   many; a local run with fewer prints a WARNING in its summary.
  --timeout        Minutes one run may take (default ${DEFAULT_RUN_TIMEOUT_MS / 60_000}, at most ${Math.floor(MAX_RUN_TIMEOUT_MS / 60_000)}). A run that takes
                   longer has its whole process group killed and is a failed run (exit 124).
  --out            Where the record goes. It must not exist yet: a record is never overwritten.
                   Default .results/<time>-<suite>-<sha7>.json in the bench package.
Records are labelled local by default; only pinned numbers decide GO or appear publicly. desktop
and pinned refuse a dirty git tree; a local record on one says dirty.`

const options = {
  'dry-run': { type: 'boolean' },
  runner: { type: 'string', multiple: true },
  bin: { type: 'string' },
  cache: { type: 'string' },
  pool: { type: 'string', multiple: true },
  isolation: { type: 'string', multiple: true },
  maxWorkers: { type: 'string' },
  interval: { type: 'string' },
  self: { type: 'boolean' },
  warm: { type: 'string' },
  cold: { type: 'string' },
  label: { type: 'string' },
  out: { type: 'string' },
  'machine-id': { type: 'string' },
  timeout: { type: 'string' },
  legs: { type: 'string' },
  baseline: { type: 'string' },
  runs: { type: 'string' },
  'wall-runs': { type: 'string' },
  plant: { type: 'boolean' },
  'no-cachegrind': { type: 'boolean' },
  'no-signals': { type: 'boolean' },
  'no-build': { type: 'boolean' },
  sha: { type: 'string' },
  'work-dir': { type: 'string' },
  'summary-file': { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const

type OptionName = keyof typeof options

// Which options each command reads (`profile` by its target: --self, Jest, or a Provino runner).
// Anything else on the command line is an error, not ignored.
// What `profile` takes for Jest and for a corpus subject: one runner, and no bin, tier or pool.
const PROFILE_RUNNER_OPTIONS: readonly OptionName[] = [
  'runner',
  'cache',
  'maxWorkers',
  'interval',
  'out',
  'timeout',
]

const COMMAND_OPTIONS: Readonly<
  Record<
    | 'generate'
    | 'list-tests'
    | 'tuning'
    | 'pinned-days'
    | 'check'
    | 'run'
    | 'kill-check'
    | 'instructions'
    | 'profile'
    | 'profile jest'
    | 'profile --self'
    | 'a corpus profile',
    readonly OptionName[]
  >
> = {
  generate: [],
  'list-tests': [],
  tuning: [],
  'pinned-days': [],
  check: ['runner', 'bin', 'isolation', 'pool', 'timeout'],
  run: [
    'runner',
    'bin',
    'isolation',
    'pool',
    'warm',
    'cold',
    'label',
    'out',
    'machine-id',
    'timeout',
  ],
  profile: [
    'runner',
    'bin',
    'cache',
    'pool',
    'isolation',
    'maxWorkers',
    'interval',
    'out',
    'timeout',
  ],
  'profile jest': PROFILE_RUNNER_OPTIONS,
  'profile --self': ['self', 'interval', 'out', 'timeout'],
  'a corpus profile': PROFILE_RUNNER_OPTIONS,
  'kill-check': ['label', 'dry-run', 'out', 'machine-id', 'timeout'],
  instructions: [
    'legs',
    'baseline',
    'out',
    'runs',
    'wall-runs',
    'plant',
    'no-cachegrind',
    'no-signals',
    'no-build',
    'sha',
    'work-dir',
    'summary-file',
  ],
}

function read(argv: readonly string[]) {
  try {
    return parseArgs({ args: [...argv], options, allowPositionals: true })
  } catch (cause) {
    throw new BenchError('BENCH_USAGE', errorMessage(cause), { cause })
  }
}

function usage(message: string): BenchError {
  return new BenchError('BENCH_USAGE', message)
}

// `Number()` would also take ` 7`, `1e1`, `0x10` and `1e21`; a count is plain decimal digits.
function count(value: string | undefined, fallback: number, flag: string): number {
  if (value === undefined) return fallback
  const parsed = Number(value)
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(parsed)) {
    throw usage(`${flag} must be a positive whole number, like 10; got ${JSON.stringify(value)}`)
  }
  return parsed
}

function timeoutMs(value: string | undefined): number {
  const ms = count(value, DEFAULT_RUN_TIMEOUT_MS / 60_000, '--timeout') * 60_000
  if (!isTimerMs(ms, 60_000)) {
    throw usage(`--timeout must be at most ${Math.floor(MAX_RUN_TIMEOUT_MS / 60_000)} minutes`)
  }
  return ms
}

function nonEmpty(value: string | undefined, flag: string): string | undefined {
  if (value !== undefined && value.trim() === '') throw usage(`${flag} must not be empty`)
  return value
}

function onlyOptions(
  command: keyof typeof COMMAND_OPTIONS,
  values: Readonly<Partial<Record<OptionName, unknown>>>,
): void {
  const allowed: readonly string[] = COMMAND_OPTIONS[command]
  for (const name of Object.keys(values)) {
    if (name !== 'help' && !allowed.includes(name)) {
      throw usage(`--${name} does not apply to ${command}`)
    }
  }
}

// One of `allowed`, or a usage error naming the flag; `undefined` when the flag was not given.
function oneOf<const Allowed extends string>(
  value: string,
  allowed: readonly Allowed[],
  flag: string,
): Allowed
function oneOf<const Allowed extends string>(
  value: string | undefined,
  allowed: readonly Allowed[],
  flag: string,
): Allowed | undefined
function oneOf<const Allowed extends string>(
  value: string | undefined,
  allowed: readonly Allowed[],
  flag: string,
): Allowed | undefined {
  if (value === undefined) return undefined
  const found = allowed.find((candidate) => candidate === value)
  if (found === undefined) throw usage(`${flag} must be ${allowed.join(' or ')}; got ${value}`)
  return found
}

function binKind(value: string | undefined): BinKind {
  return oneOf(value, BIN_KINDS, '--bin') ?? 'source'
}

// `--isolation` and `--pool` values, once each. They apply to the Provino runners only, so a command
// whose runners include none of them refuses the flags rather than ignoring them.
function provinoChoices(
  values: { readonly isolation?: string[] | undefined; readonly pool?: string[] | undefined },
  selected: readonly RunnerName[],
): { readonly isolations: readonly ProvinoIsolation[]; readonly pools: readonly BenchPool[] } {
  const isolations = [...new Set(values.isolation ?? [])].map((value) =>
    oneOf(value, PROVINO_ISOLATIONS, '--isolation'),
  )
  const pools = [...new Set(values.pool ?? [])].map((value) => oneOf(value, BENCH_POOLS, '--pool'))
  if ((isolations.length > 0 || pools.length > 0) && !selected.some(isProvinoRunner)) {
    throw usage(
      `--isolation and --pool apply to the Provino runners (provino, provino-native); got --runner ${selected.join(', ')}`,
    )
  }
  if (isolations.includes('realm') && selected.includes('provino-native')) {
    throw usage(
      '--isolation realm applies to the Jest dialect (--runner provino); provino-native has no realm tier',
    )
  }
  return { isolations, pools }
}

function runners<Allowed extends RunnerName>(
  values: readonly string[] | undefined,
  allowed: readonly Allowed[],
): readonly Allowed[] {
  if (values === undefined || values.length === 0) throw usage('pass at least one --runner')
  const parsed: Allowed[] = []
  for (const value of values) {
    const runner = oneOf(value, allowed, '--runner')
    if (!parsed.includes(runner)) parsed.push(runner)
  }
  return parsed
}

// What both forms of `profile` share: the sampling interval, the output directory and the timeout.
// `profile` takes exactly one --runner, whatever it profiles.
function oneRunner(values: { readonly runner?: readonly string[] | undefined }): string {
  const [runner, ...more] = values.runner ?? []
  if (runner === undefined || more.length > 0) throw usage('profile takes exactly one --runner')
  return runner
}

// The cache state and workers of a profiled run, for a suite and a corpus subject alike.
function profileRunOptions(values: {
  readonly cache?: string | undefined
  readonly maxWorkers?: string | undefined
}): { readonly cache: ProfileCache; readonly maxWorkers: number | undefined } {
  return {
    cache: oneOf(values.cache, PROFILE_CACHES, '--cache') ?? 'warm',
    maxWorkers:
      values.maxWorkers === undefined ? undefined : count(values.maxWorkers, 1, '--maxWorkers'),
  }
}

function profileOptions(values: {
  readonly interval?: string | undefined
  readonly out?: string | undefined
  readonly timeout?: string | undefined
}) {
  const intervalUs = count(values.interval, 1000, '--interval')
  if (intervalUs > 1_000_000) throw usage('--interval must be at most 1000000 microseconds')
  return { intervalUs, out: nonEmpty(values.out, '--out'), timeoutMs: timeoutMs(values.timeout) }
}

// What `run` and `kill-check` share: the record's label, where it goes, its machine id and the run
// timeout. The caller parses the label first (it may need it before these).
function recordOptions(
  values: {
    readonly out?: string | undefined
    readonly 'machine-id'?: string | undefined
    readonly timeout?: string | undefined
  },
  label: BenchLabel,
) {
  return {
    label,
    out: nonEmpty(values.out, '--out'),
    machineId: nonEmpty(values['machine-id'], '--machine-id'),
    timeoutMs: timeoutMs(values.timeout),
  }
}

// A generated suite by name; `profile` also names the corpus subjects it takes when it is none.
function suiteOf(command: string, name: string): SuiteSpec {
  try {
    return parseSuiteName(name)
  } catch (error) {
    if (command !== 'profile' || !(error instanceof BenchError)) throw error
    throw new BenchError(
      error.code,
      `${error.message}, or an R6 corpus repository (${CORPUS_PROFILE_SUBJECTS.join(', ')})`,
      { cause: error },
    )
  }
}

// `profile <corpus repository id>`: one runner, Provino (the packed build at its default tier) or
// the repository's own Jest, so the flags that pick a bin, a tier or a pool are refused.
function parseCorpusProfile(
  repo: string,
  values: ReturnType<typeof read>['values'],
): Extract<CliCommand, { readonly command: 'profile' }> {
  const chosen = oneOf(oneRunner(values), CORPUS_PROFILE_RUNNERS, '--runner')
  for (const flag of ['bin', 'isolation', 'pool'] as const) {
    if (values[flag] !== undefined) {
      throw usage(
        `--${flag} does not apply to a corpus subject: provino runs the packed build at its default tier (realm) and its default pool, jest is the repository's own`,
      )
    }
  }
  onlyOptions('a corpus profile', values)
  return {
    command: 'profile',
    target: {
      kind: 'corpus',
      repo,
      runner: chosen,
      ...profileRunOptions(values),
    },
    ...profileOptions(values),
  }
}

/**
 * Parses the arguments after `node cli.ts`.
 * @public
 */
export function parseCli(argv: readonly string[]): CliCommand {
  const { values, positionals } = read(argv)
  const [command, suiteName, ...extra] = positionals
  if (values.help || command === undefined || command === 'help') return { command: 'help' }
  if (command === 'kill-check') {
    // The suite set is R6's, not the caller's.
    if (suiteName !== undefined) throw usage(`kill-check takes no suite; got ${suiteName}`)
    onlyOptions(command, values)
    const label = parseLabel(values.label ?? 'local')
    const dryRun = values['dry-run'] === true
    if (dryRun && label !== 'local') {
      throw usage(
        `--dry-run needs --label local: a dry run is never a quotable record; got ${label}`,
      )
    }
    return { command, dryRun, ...recordOptions(values, label) }
  }
  if (command === 'instructions') {
    if (suiteName !== undefined) throw usage(`instructions takes no suite; got ${suiteName}`)
    onlyOptions(command, values)
    const sha = nonEmpty(values.sha, '--sha')
    if (sha !== undefined && !/^[0-9a-f]{7,40}$/.test(sha)) {
      throw usage(`--sha must be a commit's hex id; got ${JSON.stringify(sha)}`)
    }
    const legs = parseLegs(values.legs)
    // The plant is a regression in T12.13's suites; without one of them there is nothing to plant
    // in, and a guard self-test that checked nothing would read as a pass.
    if (values.plant === true && !legs.some((leg) => leg.task === 'T12.13')) {
      throw usage(
        '--plant needs a T12.13 suite leg (app-50, mock-heavy-50 or isolate-heavy) in --legs',
      )
    }
    return {
      command,
      legs,
      baseline: nonEmpty(values.baseline, '--baseline'),
      out: nonEmpty(values.out, '--out'),
      runs: count(values.runs, 1, '--runs'),
      wallRuns: count(values['wall-runs'], 5, '--wall-runs'),
      cachegrind: values['no-cachegrind'] !== true,
      plant: values.plant === true,
      signals: values['no-signals'] !== true,
      build: values['no-build'] !== true,
      sha,
      // Absolute, once: every leg's child runs in the bench package, not in this process's cwd.
      workDir: resolve(nonEmpty(values['work-dir'], '--work-dir') ?? DEFAULT_WORK_DIR),
      summaryFile: nonEmpty(values['summary-file'], '--summary-file'),
    }
  }
  if (command === 'profile' && values.self === true) {
    if (suiteName !== undefined) throw usage(`profile --self takes no suite; got ${suiteName}`)
    onlyOptions('profile --self', values)
    return { command, target: { kind: 'self' }, ...profileOptions(values) }
  }
  if (command === 'tuning') {
    onlyOptions(command, values)
    if (suiteName !== undefined) throw usage(`tuning takes no argument; got ${suiteName}`)
    return { command }
  }
  if (command === 'pinned-days') {
    onlyOptions(command, values)
    const files = positionals.slice(1)
    if (files.length === 0) throw usage('pinned-days needs the saved pinned records to compare')
    return { command, files }
  }
  if (command === 'list-tests') {
    onlyOptions(command, values)
    if (suiteName === undefined) throw usage('list-tests needs a project directory')
    if (extra.length > 0) throw usage(`unexpected argument ${extra[0]}`)
    return { command, dir: suiteName }
  }
  if (suiteName === undefined) throw usage(`${command} needs a suite`)
  if (extra.length > 0) throw usage(`unexpected argument ${extra[0]}`)
  if (command === 'profile' && CORPUS_PROFILE_SUBJECTS.includes(suiteName)) {
    return parseCorpusProfile(suiteName, values)
  }
  const suite = suiteOf(command, suiteName)
  switch (command) {
    case 'generate':
      onlyOptions(command, values)
      return { command, suite }
    case 'check': {
      onlyOptions(command, values)
      const selected = runners(values.runner, RUNNERS)
      return {
        command,
        suite,
        runners: selected,
        bin: binKind(values.bin),
        ...provinoChoices(values, selected),
        timeoutMs: timeoutMs(values.timeout),
      }
    }
    case 'run': {
      onlyOptions(command, values)
      const warm = count(values.warm, DEFAULT_WARM_RUNS, '--warm')
      const cold = count(values.cold, DEFAULT_COLD_RUNS, '--cold')
      const label = parseLabel(values.label ?? 'local')
      // The label's policy sets the floor (the R5 protocol for any record that can be quoted).
      const tooFew = runsProblem(label, 'warm', warm) ?? runsProblem(label, 'cold', cold)
      if (tooFew !== undefined) throw usage(`${tooFew}; got --warm ${warm} --cold ${cold}`)
      const selected = runners(values.runner, TIMED_RUNNERS)
      return {
        command,
        suite,
        runners: selected,
        bin: binKind(values.bin),
        ...provinoChoices(values, selected),
        warm,
        cold,
        ...recordOptions(values, label),
      }
    }
    case 'profile': {
      const runner = oneRunner(values)
      for (const flag of ['isolation', 'pool'] as const) {
        if ((values[flag]?.length ?? 0) > 1) throw usage(`profile takes at most one --${flag}`)
      }
      const only = oneOf(runner, PROFILE_RUNNERS, '--runner')
      onlyOptions(only === 'jest' ? 'profile jest' : 'profile', values)
      const {
        isolations: [isolation],
        pools: [pool],
      } = provinoChoices(values, [only])
      return {
        command,
        target: {
          kind: 'suite',
          suite,
          runner: only,
          bin: binKind(values.bin),
          pool,
          isolation,
          ...profileRunOptions(values),
        },
        ...profileOptions(values),
      }
    }
    default:
      throw usage(`unknown command ${command}`)
  }
}
