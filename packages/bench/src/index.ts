// @provino/bench: Provino's benchmark protocol (Track 12 R5) and its synthetic suites.
export type { CliCommand } from './cli-args.ts'
export { readRunRef } from './environment.ts'
export { BenchError, type BenchErrorCode } from './errors.ts'
export type { ExecOutcome, ExecProcess, ExecRequest } from './exec.ts'
export {
  evaluateKillCheck,
  formatKillCheck,
  ISOLATION_SUITE,
  type IsolationCheck,
  KILL_CRITERION,
  type KillCheckSuite,
  type KillCheckVerdict,
  type KillCriterion,
  type ParityCheck,
  R6_SUITES,
  type SpeedCheck,
  type SuiteVerdict,
} from './kill-check.ts'
export type { StatusParity } from './parity.ts'
export {
  type DayInput,
  type DayRecord,
  type DaysVerdict,
  evaluateDays,
  formatDays,
  PINNED_DAYS_MAX_SPREAD,
  PINNED_DAYS_MIN,
  parseDayRecord,
} from './pinned/days.ts'
export {
  formatConditions,
  formatCpuList,
  type HostProbe,
  parseCpuList,
  readHostTuning,
  readTuning,
  requirePinnedMachine,
  type TuningCondition,
  tuningConditions,
} from './pinned/tuning.ts'
export { buildRecord, LABEL_POLICY, type LabelPolicy, parseLabel } from './report.ts'
export {
  type BenchSpec,
  type BenchSubjectSpec,
  type CacheDir,
  type CacheKind,
  type RunEvent,
  type RunPhase,
  runBench,
} from './run-bench.ts'
export {
  type BootstrapOptions,
  type Interval,
  type RatioInterval,
  ratioCi,
  wallStats,
} from './stats.ts'
export {
  parseSuiteName,
  planRunner,
  type RunnerName,
  type RunnerPlan,
  type SuiteSpec,
  type TimedRunnerName,
} from './suites.ts'
export {
  type ProcessEntry,
  type ProcessTableReader,
  type RssSampler,
  startRssSampler,
  sumTreeRssMib,
} from './tree-rss.ts'
