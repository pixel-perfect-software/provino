// Benchmark records (Track 12 §Types → site data contract, R5). `@provino/bench` writes them and
// the site charts them. Brief 2 puts them here rather than in `@provino/harness/site`, which
// re-exports them.
import type { IsolationTier } from './isolation.ts'
import type { RunEnvironment, RunnerId } from './result.ts'

/**
 * Where a benchmark ran (`.claude/rules/benchmarks.md`): `local` is any laptop or CI box and is a
 * development signal only; `desktop` is the pinned-core container on Tyler's desktop (Phase 0–1
 * provisional numbers); `pinned` is D66's pinned-core container on a tuned Linux machine, with every
 * tuning condition read back and recorded in `machine.tuning`. A `pinned` record is the strictest label; the verdict of any other label is provisional.
 * @public
 */
export type BenchLabel = 'local' | 'desktop' | 'pinned'

/**
 * The commit a record was measured at.
 * @public
 */
export interface RunRef {
  readonly sha: string
  /** ISO 8601. When the bench started, not when it finished. */
  readonly date: string
  /**
   * True when `git status --porcelain` was non-empty when the bench started, so `sha` does not
   * describe the code that was measured. The bench refuses `desktop` and `pinned` runs on a dirty
   * tree.
   */
  readonly dirty: boolean
  readonly release?: string
}

/**
 * A subject's isolation: one of Provino's tiers, or whatever the runner does by default.
 * @public
 */
export type IsolationMode = IsolationTier | 'runner-default'

/**
 * One thing being measured: a runner, its version and isolation, and how to reproduce it.
 * @public
 */
export interface BenchSubject {
  readonly runner: RunnerId | 'bun' | 'rstest' | 'node:test'
  readonly version: string
  readonly isolation: IsolationMode
  /** The exact command, reproducible from the repo root. */
  readonly command: string
  readonly configPath?: string
}

/**
 * Wall-clock statistics over a subject's timed runs (Track 12 R5).
 * @public
 */
export interface WallStats {
  readonly runs: number
  readonly medianMs: number
  readonly q1Ms: number
  readonly q3Ms: number
  readonly minMs: number
  readonly maxMs: number
  /** Bootstrap 95% CI of the median (2,000 resamples). */
  readonly ciLowMs: number
  readonly ciHighMs: number
  /** Coefficient of variation: standard deviation over mean. */
  readonly cv: number
  /** Every timed run, in run order. None are ever dropped. */
  readonly samplesMs: readonly number[]
}

/**
 * One subject on one suite with one cache state.
 * @public
 */
export interface BenchResult {
  /** The suite, e.g. `app-500`. */
  readonly benchId: string
  readonly subject: BenchSubject
  readonly cache: 'cold' | 'warm'
  readonly wall: WallStats
  /** Peak RSS summed over the process tree, in MiB. */
  readonly peakRssMb?: number
  readonly cpuUserMs?: number
  readonly cpuSysMs?: number
  /** Instruction count, for regression tracking only. */
  readonly instructions?: number
  /** False if any run failed. Failing runs are never charted as speed. */
  readonly ok: boolean
  /**
   * A run that did not exit 0 still passed when it matched this: a stored run of the same build
   * whose failures were already explained, by its exit code and its test counts. Absent: a run
   * passes only by exiting 0.
   */
  readonly expectedExit?: BenchExpectedExit
}

/**
 * The stored run a timed run may match instead of exiting 0: its exit code, and the total and
 * failed test counts its summary reported.
 * @public
 */
export interface BenchExpectedExit {
  readonly exitCode: number
  readonly tests: { readonly total: number; readonly failed: number }
}

/**
 * What the machine was tuned to when a benchmark ran (Track 12 R5: governor, turbo, SMT, pinned
 * cores). It is read from `/sys` and `/proc` on Linux, never assumed, so a `pinned` record shows
 * the conditions it was measured under. A value the kernel doesn't expose is `unknown` (or
 * `unreadable` for the governor), which a `pinned` label refuses.
 * @public
 */
export interface BenchTuning {
  /** The cpufreq governor of the pinned cores: `performance`, or the distinct ones joined by commas. */
  readonly governor: string
  /** Whether turbo (boost) is off. */
  readonly turbo: 'off' | 'on' | 'unknown'
  /** The `/sys` files turbo was read from (`intel_pstate/no_turbo`, `cpufreq/boost`), or `none`. */
  readonly turboControl: string
  /** Simultaneous multithreading: `unsupported` is a CPU with none. */
  readonly smt: 'off' | 'on' | 'unsupported' | 'unknown'
  /** The cores this process may run on (`Cpus_allowed_list`), as a list such as `2-5`. */
  readonly pinnedCores: string
  /** The kernel's isolated cores (`isolcpus`), as a list; empty when none. */
  readonly isolatedCores: string
  /** Every online core. */
  readonly onlineCores: string
  /** Whether the bench ran inside the bench container. */
  readonly container: boolean
  /** Whether the machine had no network interface but loopback (`--network none`). */
  readonly networkOff: boolean
}

/**
 * The wait in one suite's tests that no runner can shorten, measured on one runner: the tests' own
 * real timers and child processes, run in band and attributed to files by the run's own report.
 * @public
 */
export interface BenchFloorReading {
  readonly runner: BenchSubject['runner']
  readonly version: string
  readonly isolation: IsolationMode
  /** False when the floor run failed, timed out or left no usable events; `problem` says why. */
  readonly ok: boolean
  readonly problem?: string
  /** Files the run's report attributed events to. */
  readonly files: number
  /** The reading: the larger of `criticalPathMs` and `workMs` divided by `BenchFloor.slots`. */
  readonly floorMs: number
  /** The longest single file's wait (a lower bound on the suite's wall at any worker count). */
  readonly criticalPathMs: number
  /** That file, relative to the subject's working directory. */
  readonly criticalPathFile?: string
  /** The waits of every file, summed. */
  readonly workMs: number
  /** The part of `workMs` that came from timers. */
  readonly timersMs: number
  /** The part of `workMs` that came from child processes. */
  readonly childrenMs: number
  /** Events with nothing inside the window of the file that scheduled them, so they were not used. */
  readonly droppedEvents: number
}

/**
 * One suite's floor: a reading for each runner, taken the same way.
 * @public
 */
export interface BenchFloor {
  readonly benchId: string
  readonly method: 'real-timers-and-children-in-band'
  /** The divisor of the work bound: the cores the bench could use. */
  readonly slots: number
  readonly readings: readonly BenchFloorReading[]
}

/**
 * One benchmark session: every result, the machine, and the commit. `machine.tuning` is read on
 * Linux; a `pinned` record always has it.
 * @public
 */
export interface BenchRecord {
  readonly schemaVersion: 1
  readonly label: BenchLabel
  readonly ref: RunRef
  readonly machine: RunEnvironment & {
    readonly id: string
    readonly governor?: string
    readonly tuning?: BenchTuning
  }
  readonly results: readonly BenchResult[]
  /** Each corpus suite's floor. Absent on a record taken without a floor pass. */
  readonly floors?: readonly BenchFloor[]
}
